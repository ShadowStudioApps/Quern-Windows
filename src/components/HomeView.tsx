import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Folder,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UserCheck,
} from "lucide-react";
import {
  buildProgressByTitleKey,
  homeEpisodeTag,
  latestContinueWatchingCards,
  resolveHeroResumeState,
} from "../data/continueWatching";
import {
  isMovieWatched,
  watchedMovieIdsFromRecords,
} from "../data/detailsPolicy";
import { isFinishedProgress } from "../data/sourceStreamGuard";
import { canonicalSeriesKeyFromId } from "../data/outTodayEpisodes";
import {
  PublicUpdateState,
  shouldShowHomeUpdateBanner,
} from "../data/updatePolicy";
import { QuernStrings } from "../i18n/strings";
import { UpdateDownloadProgressBar } from "./UpdateDialogs";
import {
  CatalogRow,
  CollectionFolder,
  HomeCollection,
  HomePreferences,
  MediaItem,
  WatchProgressItem,
  resolveDisplayImageUrl,
  upgradeTmdbBackdrop,
} from "../model/state";

function applyHomeRowOrder(rows: CatalogRow[], order: string[]): CatalogRow[] {
  if (!order.length) return rows;
  const byId = new Map(rows.map((r) => [r.rowId, r]));
  const ordered: CatalogRow[] = [];
  const seen = new Set<string>();
  for (const key of order) {
    const found = byId.get(key);
    if (found && !seen.has(found.rowId)) {
      ordered.push(found);
      seen.add(found.rowId);
    }
  }
  for (const r of rows) {
    if (!seen.has(r.rowId)) {
      ordered.push(r);
    }
  }
  return ordered;
}

export function HomeView({
  rows,
  collections,
  homeRowOrder,
  continueWatching,
  newEpisodeBadges,
  loading,
  hasAddons,
  homePrefs,
  safeModeActive = false,
  updateState,
  strings,
  onSelectMedia,
  onResumeProgress,
  onRefresh,
  onOpenAccount,
  onOpenAddons,
  onRestartNormally,
  onOpenDiagnostics,
  onOpenUpdateWhatsNew,
  onStartOrInstallUpdate,
  onCancelUpdateDownload,
  onDismissUpdate,
  onBrowseWebdav,
  onRemoveContinueWatching,
  onMarkContinueWatchingWatched,
  onOpenCollectionFolder,
}: {
  rows: CatalogRow[];
  collections: HomeCollection[];
  homeRowOrder: string[];
  continueWatching: WatchProgressItem[];
  newEpisodeBadges?: Map<string, string>;
  loading: boolean;
  hasAddons: boolean;
  homePrefs: HomePreferences;
  safeModeActive?: boolean;
  updateState?: PublicUpdateState;
  strings: QuernStrings;
  onSelectMedia: (item: MediaItem) => void;
  onResumeProgress: (prog: WatchProgressItem) => void;
  onRefresh: () => void;
  onOpenAccount: () => void;
  onOpenAddons: () => void;
  onRestartNormally?: () => void;
  onOpenDiagnostics?: () => void;
  onOpenUpdateWhatsNew?: () => void;
  onStartOrInstallUpdate?: () => void;
  onCancelUpdateDownload?: () => void;
  onDismissUpdate?: (version: string) => void;
  onBrowseWebdav?: (serverId: string, serverName: string) => void;
  onRemoveContinueWatching?: (prog: WatchProgressItem) => void;
  onMarkContinueWatchingWatched?: (prog: WatchProgressItem) => void;
  onOpenCollectionFolder?: (folder: CollectionFolder) => void;
}) {
  const [focusedHero, setFocusedHero] = useState<MediaItem | null>(null);
  const [cwMenuKey, setCwMenuKey] = useState<string | null>(null);

  const folderById = useMemo(() => {
    const map = new Map<string, CollectionFolder>();
    for (const col of collections) {
      for (const f of col.folders) {
        map.set(`folder_${f.id}`, f);
      }
    }
    return map;
  }, [collections]);

  // Pinned collection rows display their folders as clickable cards (contents fetched only on click).
  const combinedRows = useMemo(() => {
    const pinnedRows: CatalogRow[] = collections
      .filter((c) => c.pinned && c.folders.length > 0)
      .map((col) => ({
        rowId: `collection_${col.id}`,
        title: col.name,
        addonName: strings.collectionsTitle,
        mediaType: "mixed",
        items: col.folders.map((folder) => ({
          id: `folder_${folder.id}`,
          mediaType: folder.mediaType || "movie",
          title: folder.title,
          posterUrl: folder.image ?? null,
          backdropUrl: folder.image ?? null,
          logoUrl: null,
          year: null,
          rating: null,
          description: null,
          genres: [folder.source],
        })),
      }));

    return applyHomeRowOrder([...rows, ...pinnedRows], homeRowOrder);
  }, [rows, collections, homeRowOrder, strings.collectionsTitle]);

  const sortedContinueWatching = useMemo(() => {
    // B1: Group ONE card per series (latest updatedAt) & apply WatchedPolicy BEFORE sort
    const active = latestContinueWatchingCards(continueWatching);
    const list = [...active];
    if (homePrefs.continueWatchingSort === "progress_desc") {
      list.sort((a, b) => {
        const pa = a.durationMs > 0 ? a.positionMs / a.durationMs : 0;
        const pb = b.durationMs > 0 ? b.positionMs / b.durationMs : 0;
        return pb - pa;
      });
    } else if (homePrefs.continueWatchingSort === "title_az") {
      list.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    return list;
  }, [continueWatching, homePrefs.continueWatchingSort]);

  const progressByTitleKey = useMemo(
    () => buildProgressByTitleKey(continueWatching),
    [continueWatching]
  );

  const watchedMovieIds = useMemo(
    () => watchedMovieIdsFromRecords(continueWatching),
    [continueWatching]
  );

  const safeBanner = safeModeActive ? (
    <div className="q-safemode-banner">
      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, fontWeight: 600 }}>
        <AlertTriangle size={18} color="#fbbf24" />
        <span>{strings.safeModeBannerText}</span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {onRestartNormally && (
          <button className="q-btn primary" onClick={onRestartNormally}>
            {strings.restartNormallyBtn}
          </button>
        )}
        {onOpenDiagnostics && (
          <button className="q-btn" onClick={onOpenDiagnostics}>
            {strings.sendReportBtn}
          </button>
        )}
      </div>
    </div>
  ) : null;

  const availableUpdate =
    updateState && shouldShowHomeUpdateBanner(updateState) ? updateState.available : null;
  const updateBanner = availableUpdate && updateState ? (
    <div
      className="q-glass-card"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: "14px 18px",
        border: "1px solid var(--q-border-strong)",
        background: "linear-gradient(135deg, var(--q-accent-soft) 0%, rgba(12,15,22,0.88) 70%)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          <Sparkles size={18} color="var(--q-accent)" style={{ flexShrink: 0 }} />
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>
              {strings.updateBannerTitle.split("{version}").join(availableUpdate.version)}
            </div>
            <div style={{ fontSize: 12, color: "var(--q-text-muted)" }}>
              {strings.updateBannerSubtitle}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {updateState.download.phase === "downloading" ? (
            onCancelUpdateDownload && (
              <button className="q-btn" onClick={onCancelUpdateDownload}>
                {strings.updateCancelBtn}
              </button>
            )
          ) : (
            <>
              {onOpenUpdateWhatsNew && (
                <button className="q-btn" onClick={onOpenUpdateWhatsNew}>
                  {strings.updateWhatsNewBtn}
                </button>
              )}
              {onStartOrInstallUpdate && (
                <button className="q-btn primary" onClick={onStartOrInstallUpdate}>
                  {updateState.download.phase === "ready"
                    ? strings.updateDownloadReadyBtn
                    : strings.updateBtn}
                </button>
              )}
              {onDismissUpdate && (
                <button className="q-btn" onClick={() => onDismissUpdate(availableUpdate.version)}>
                  {strings.updateLaterBtn}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {updateState.download.phase === "downloading" && (
        <UpdateDownloadProgressBar download={updateState.download} strings={strings} />
      )}
    </div>
  ) : null;

  if (!hasAddons) {
    return (
      <div style={{ maxWidth: 740, paddingTop: 12, display: "flex", flexDirection: "column", gap: 18 }}>
        {safeBanner}
        {updateBanner}
        <div className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, color: "var(--q-text-muted)", fontSize: 12.5 }}>
            <Sparkles size={16} />
            <span>Quern Windows · v1.0.0</span>
          </div>
          <h1 className="q-serif-title" style={{ fontSize: 32 }}>
            {strings.emptyHomeTitle}
          </h1>
          <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.7, color: "#cbd5e1" }}>
            {strings.emptyHomeDesc}
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, paddingTop: 4 }}>
            <button className="q-btn primary" onClick={onOpenAccount}>
              <UserCheck size={16} />
              <span>{strings.signInAccountBtn}</span>
            </button>
            <button className="q-btn" onClick={onOpenAddons}>
              <Plus size={16} />
              <span>{strings.addAddonBtn}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const defaultHero = combinedRows.find((r) => !r.rowId.startsWith("collection_"))?.items[0] ?? combinedRows[0]?.items[0] ?? null;
  const hero = homePrefs.showHeroBanner ? focusedHero ?? defaultHero : null;
  const heroResume = hero ? resolveHeroResumeState(hero, progressByTitleKey) : null;
  const heroArt = hero
    ? resolveDisplayImageUrl(upgradeTmdbBackdrop(hero.backdropUrl ?? hero.posterUrl, "w1280"))
    : null;

  const baseW =
    homePrefs.cardSize === "compact"
      ? 128
      : homePrefs.cardSize === "large"
        ? 176
        : homePrefs.cardSize === "xlarge"
          ? 204
          : 152;
  const posterW = homePrefs.cardShape === "landscape" ? Math.round(baseW * 1.48) : baseW;
  const posterH =
    homePrefs.cardShape === "landscape"
      ? Math.round(posterW * (9 / 16))
      : homePrefs.cardShape === "square"
        ? posterW
        : Math.round(posterW * 1.5);
  const cornerRadius =
    homePrefs.cardCorner === "sharp" ? 5 : homePrefs.cardCorner === "extra_rounded" ? 22 : 14;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 30 }}>
      {safeBanner}
      {updateBanner}

      {/* Sharp Living Hero Spotlight (follows focused/hovered title) */}
      {hero && (
        <section
          style={{
            position: "relative",
            minHeight: 350,
            borderRadius: 22,
            overflow: "hidden",
            border: "1px solid var(--q-border)",
            background: "rgba(10,12,18,0.88)",
            display: "flex",
            alignItems: "flex-end",
            padding: "32px 34px",
            boxShadow: "0 22px 54px rgba(0,0,0,0.48)",
          }}
        >
          {heroArt && (
            <img
              src={heroArt}
              alt=""
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                objectFit: "cover",
                objectPosition: "center 24%",
                filter: "brightness(0.82)",
                transition: "opacity 220ms ease",
              }}
            />
          )}
          <div
            style={{
              position: "absolute",
              inset: 0,
              background:
                "linear-gradient(90deg, rgba(6,8,13,0.92) 0%, rgba(6,8,13,0.56) 52%, rgba(6,8,13,0.14) 100%), linear-gradient(180deg, rgba(6,8,13,0.12) 0%, rgba(6,8,13,0.90) 100%)",
            }}
          />
          <div
            style={{
              position: "relative",
              zIndex: 2,
              maxWidth: 640,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {hero.logoUrl ? (
              <img
                src={hero.logoUrl}
                alt={hero.title}
                style={{ maxHeight: 74, maxWidth: 340, objectFit: "contain", objectPosition: "left" }}
              />
            ) : (
              <h1 className="q-serif-title" style={{ fontSize: 36 }}>
                {hero.title}
              </h1>
            )}
            <div style={{ display: "flex", gap: 10, fontSize: 13, color: "#cbd5e1", flexWrap: "wrap" }}>
              {hero.year && <span>{hero.year}</span>}
              {hero.rating && <span>★ {hero.rating}</span>}
              {hero.genres.slice(0, 3).map((g) => (
                <span
                  key={g}
                  style={{
                    padding: "2px 9px",
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.10)",
                    fontSize: 11.5,
                  }}
                >
                  {g}
                </span>
              ))}
            </div>
            {hero.description && (
              <p
                style={{
                  margin: 0,
                  fontSize: 14,
                  lineHeight: 1.55,
                  color: "#e2e8f0",
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {hero.description}
              </p>
            )}
            <div style={{ display: "flex", gap: 10, paddingTop: 6, flexWrap: "wrap" }}>
              {heroResume ? (
                <>
                  <button
                    className="q-btn primary"
                    onClick={() => onResumeProgress(heroResume.progress)}
                  >
                    <Play size={15} fill="currentColor" />
                    <span>
                      {strings.resumeBtn}
                      {heroResume.episodeTag ? ` ${heroResume.episodeTag}` : ""}
                      {heroResume.minutesLeft > 0
                        ? ` · ${heroResume.minutesLeft} ${strings.heroMinLeft}`
                        : ""}
                    </span>
                  </button>
                  <button className="q-btn" onClick={() => onSelectMedia(hero)}>
                    <span>{strings.viewDetailsBtn}</span>
                  </button>
                </>
              ) : (
                <button className="q-btn primary" onClick={() => onSelectMedia(hero)}>
                  <Play size={15} fill="currentColor" />
                  <span>{strings.viewDetailsBtn}</span>
                </button>
              )}
              <button className="q-btn" onClick={onRefresh}>
                <RefreshCw size={15} />
                <span>{strings.refreshBtn}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Continue Watching */}
      {homePrefs.showContinueWatching && sortedContinueWatching.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h2 className="q-serif-title" style={{ fontSize: 21 }}>
            {strings.continueWatching}
          </h2>
          <div style={{ display: "flex", gap: 16, overflowX: "auto", paddingBottom: 8 }}>
            {sortedContinueWatching.map((cw) => {
              const cardKey = `${cw.profileId}_${cw.contentId}`;
              const epTag = homeEpisodeTag(cw) ?? cw.episodeLabel;
              const isNextUp =
                cw.mediaType === "series" && isFinishedProgress(cw.positionMs, cw.durationMs);
              const pct =
                cw.durationMs > 0
                  ? Math.min(100, Math.max(3, Math.round((cw.positionMs / cw.durationMs) * 100)))
                  : 0;
              const menuOpen = cwMenuKey === cardKey;
              return (
                <div
                  key={cardKey}
                  style={{ position: "relative", width: 248, flexShrink: 0 }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCwMenuKey(menuOpen ? null : cardKey);
                  }}
                >
                  <button
                    onClick={() => {
                      setCwMenuKey(null);
                      onResumeProgress(cw);
                    }}
                    style={{
                      position: "relative",
                      width: 248,
                      height: 144,
                      borderRadius: cornerRadius,
                      overflow: "hidden",
                      border: "1px solid var(--q-border)",
                      background: "#0b0e16",
                      textAlign: "start",
                      display: "block",
                    }}
                  >
                    {(cw.backdropUrl || cw.posterUrl) && (
                      <img
                        src={resolveDisplayImageUrl(upgradeTmdbBackdrop(cw.backdropUrl ?? cw.posterUrl, "w780")) ?? ""}
                        alt={cw.title}
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    )}
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        background: "linear-gradient(180deg, transparent 35%, rgba(0,0,0,0.88) 100%)",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "flex-end",
                        padding: "10px 12px 12px",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 700,
                          color: "#fff",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {cw.title}
                      </div>
                      {(epTag || isNextUp) && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#cbd5e1" }}>
                          {epTag && <span>{epTag}</span>}
                          {isNextUp && (
                            <span
                              style={{
                                padding: "1px 6px",
                                borderRadius: 999,
                                background: "rgba(59,130,246,0.28)",
                                color: "#bfdbfe",
                                fontSize: 10.5,
                                fontWeight: 700,
                              }}
                            >
                              {strings.cwNextUpBadge}
                            </span>
                          )}
                          {(() => {
                            const newCode = newEpisodeBadges?.get(
                              canonicalSeriesKeyFromId(cw.episodeId || cw.contentId)
                            );
                            return newCode ? (
                              <span
                                style={{
                                  padding: "1px 7px",
                                  borderRadius: 999,
                                  background: "var(--q-accent)",
                                  color: "var(--q-accent-ink)",
                                  fontSize: 10.5,
                                  fontWeight: 800,
                                }}
                              >
                                {strings.newEpisodeBadge} · {newCode}
                              </span>
                            ) : null;
                          })()}
                        </div>
                      )}
                      <div
                        style={{
                          marginTop: 7,
                          height: 4,
                          borderRadius: 999,
                          background: "rgba(255,255,255,0.22)",
                          overflow: "hidden",
                        }}
                      >
                        <div style={{ width: `${pct}%`, height: "100%", background: "var(--q-focus-ring)" }} />
                      </div>
                    </div>
                  </button>

                  {(onRemoveContinueWatching || onMarkContinueWatchingWatched) && (
                    <button
                      type="button"
                      aria-label="Actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCwMenuKey(menuOpen ? null : cardKey);
                      }}
                      style={{
                        position: "absolute",
                        top: 8,
                        insetInlineEnd: 8,
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        background: "rgba(5,7,12,0.78)",
                        border: "1px solid rgba(255,255,255,0.18)",
                        color: "#f8fafc",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <MoreHorizontal size={15} />
                    </button>
                  )}

                  {menuOpen && (
                    <div
                      style={{
                        position: "absolute",
                        top: 40,
                        insetInlineEnd: 8,
                        zIndex: 40,
                        minWidth: 205,
                        background: "var(--surface-solid, #141925)",
                        border: "1px solid rgba(255,255,255,0.16)",
                        borderRadius: 12,
                        padding: 6,
                        boxShadow: "0 14px 36px rgba(0,0,0,0.6)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onMarkContinueWatchingWatched && (
                        <button
                          type="button"
                          className="q-btn"
                          style={{ justifyContent: "flex-start", width: "100%", fontSize: 12.5, padding: "7px 10px" }}
                          onClick={() => {
                            setCwMenuKey(null);
                            onMarkContinueWatchingWatched(cw);
                          }}
                        >
                          <CheckCircle2 size={14} />
                          <span>{strings.cwMarkWatchedBtn}</span>
                        </button>
                      )}
                      {onRemoveContinueWatching && (
                        <button
                          type="button"
                          className="q-btn danger"
                          style={{ justifyContent: "flex-start", width: "100%", fontSize: 12.5, padding: "7px 10px" }}
                          onClick={() => {
                            setCwMenuKey(null);
                            onRemoveContinueWatching(cw);
                          }}
                        >
                          <Trash2 size={14} />
                          <span>{strings.cwRemoveBtn}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {loading && combinedRows.length === 0 && (
        <div className="q-glass-card" style={{ color: "#cbd5e1", fontSize: 14 }}>
          {strings.loadingCatalogs}
        </div>
      )}

      {/* Ordered Addon Catalog & Pinned Collection Rows */}
      {combinedRows.map((row) => (
        <CatalogRowCarousel
          key={row.rowId}
          row={row}
          posterW={posterW}
          posterH={posterH}
          cornerRadius={cornerRadius}
          showRating={homePrefs.showPosterRatings}
          showLabels={homePrefs.showPosterLabels}
          isLandscape={homePrefs.cardShape === "landscape"}
          watchedMovieIds={watchedMovieIds}
          onFocusMedia={(item) => {
            if (!folderById.has(item.id)) setFocusedHero(item);
          }}
          onSelectMedia={(item) => {
            const folder = folderById.get(item.id);
            if (folder && onOpenCollectionFolder) {
              onOpenCollectionFolder(folder);
            } else {
              onSelectMedia(item);
            }
          }}
          onBrowseWebdav={onBrowseWebdav}
          browseLabel={strings.mediaServerBrowseFiles}
        />
      ))}
    </div>
  );
}

function CatalogRowCarousel({
  row,
  posterW,
  posterH,
  cornerRadius,
  showRating,
  showLabels,
  isLandscape,
  watchedMovieIds,
  onFocusMedia,
  onSelectMedia,
  onBrowseWebdav,
  browseLabel,
}: {
  row: CatalogRow;
  posterW: number;
  posterH: number;
  cornerRadius: number;
  showRating: boolean;
  showLabels: boolean;
  isLandscape: boolean;
  watchedMovieIds: Set<string>;
  onFocusMedia: (item: MediaItem) => void;
  onSelectMedia: (item: MediaItem) => void;
  onBrowseWebdav?: (serverId: string, serverName: string) => void;
  browseLabel?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  const scrollRow = (dir: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 640, behavior: "smooth" });
  };

  const isCollection = row.rowId.startsWith("collection_");
  const webdavMatch = /^server_(.+)_files$/.exec(row.rowId);

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          {isCollection && <Folder size={17} color="var(--q-focus-ring)" />}
          <h2 className="q-serif-title" style={{ fontSize: 20 }}>
            {row.title}
          </h2>
          <span style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>{row.addonName}</span>
          {webdavMatch && onBrowseWebdav && (
            <button
              type="button"
              className="q-btn"
              style={{ padding: "4px 10px", fontSize: 12 }}
              onClick={() => onBrowseWebdav(webdavMatch[1], row.addonName || row.title)}
            >
              {browseLabel ?? "Browse Files"}
            </button>
          )}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="q-btn" style={{ padding: "5px 8px" }} onClick={() => scrollRow(-1)}>
            <ChevronLeft size={15} />
          </button>
          <button className="q-btn" style={{ padding: "5px 8px" }} onClick={() => scrollRow(1)}>
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      <div ref={scrollerRef} style={{ display: "flex", gap: 15, overflowX: "auto", paddingBottom: 10 }}>
        {row.items.map((item) => (
          <PosterCard
            key={`${row.rowId}_${item.id}`}
            item={item}
            width={posterW}
            height={posterH}
            cornerRadius={cornerRadius}
            showRating={showRating}
            showLabels={showLabels}
            useBackdrop={isLandscape}
            watched={isMovieWatched(item, watchedMovieIds)}
            onFocus={() => onFocusMedia(item)}
            onClick={() => onSelectMedia(item)}
          />
        ))}
      </div>
    </section>
  );
}

export function PosterCard({
  item,
  width = 152,
  height = 228,
  cornerRadius = 14,
  showRating = true,
  showLabels = true,
  useBackdrop = false,
  watched = false,
  onFocus,
  onClick,
}: {
  item: MediaItem;
  width?: number;
  height?: number;
  cornerRadius?: number;
  showRating?: boolean;
  showLabels?: boolean;
  useBackdrop?: boolean;
  watched?: boolean;
  onFocus?: () => void;
  onClick: () => void;
}) {
  const artSrc = resolveDisplayImageUrl(
    useBackdrop ? item.backdropUrl ?? item.posterUrl : item.posterUrl ?? item.backdropUrl
  );

  return (
    <button
      onClick={onClick}
      onMouseEnter={onFocus}
      onFocus={onFocus}
      style={{
        width,
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        textAlign: "start",
      }}
    >
      <div
        style={{
          position: "relative",
          width,
          height,
          borderRadius: cornerRadius,
          overflow: "hidden",
          background: "rgba(18,22,32,0.85)",
          border: "1px solid var(--q-border)",
          boxShadow: "0 10px 26px rgba(0,0,0,0.42)",
          transition: "transform 150ms ease, border-color 150ms ease",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.transform = "translateY(-4px) scale(1.03)";
          e.currentTarget.style.borderColor = "var(--q-focus-ring)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.transform = "none";
          e.currentTarget.style.borderColor = "var(--q-border)";
        }}
      >
        {artSrc ? (
          <img
            src={artSrc}
            alt={item.title}
            loading="lazy"
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 12,
              textAlign: "center",
              fontFamily: "var(--q-serif)",
              fontSize: 14,
              color: "#cbd5e1",
            }}
          >
            {item.title}
          </div>
        )}
        {showRating && item.rating && (
          <span
            style={{
              position: "absolute",
              top: 8,
              insetInlineEnd: 8,
              padding: "2px 7px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              background: "rgba(5,7,12,0.78)",
              border: "1px solid rgba(255,255,255,0.14)",
              color: "#f8fafc",
            }}
          >
            ★ {item.rating}
          </span>
        )}
        {watched && item.mediaType === "movie" && (
          <span
            aria-label="Watched"
            style={{
              position: "absolute",
              top: 8,
              insetInlineStart: 8,
              width: 24,
              height: 24,
              borderRadius: 999,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 12,
              fontWeight: 800,
              background: "rgba(34,197,94,0.92)",
              color: "#052e16",
              boxShadow: "0 2px 8px rgba(0,0,0,0.45)",
            }}
          >
            ✓
          </span>
        )}
      </div>
      {showLabels && (
        <div>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "#f8fafc",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {item.title}
          </div>
          {item.year && <div style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>{item.year}</div>}
        </div>
      )}
    </button>
  );
}
