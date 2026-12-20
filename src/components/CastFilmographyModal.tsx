import React, { useEffect, useState } from "react";
import { Loader2, User, X } from "lucide-react";
import { searchAllAddons, tmdbPersonTitles } from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import { MediaItem } from "../model/state";
import { PosterCard } from "./HomeView";

interface CastFilmographyModalProps {
  name: string;
  personId: number | null;
  watchedMovieIds: Set<string>;
  showRating: boolean;
  showLabels: boolean;
  strings: QuernStrings;
  onClose: () => void;
  onSelectMedia: (item: MediaItem) => void;
}

export const CastFilmographyModal: React.FC<CastFilmographyModalProps> = ({
  name,
  personId,
  watchedMovieIds,
  showRating,
  showLabels,
  strings,
  onClose,
  onSelectMedia,
}) => {
  const [displayName, setDisplayName] = useState(name);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setDisplayName(name);
    void (async () => {
      try {
        const tmdbRes = await tmdbPersonTitles(name, personId);
        if (!alive) return;
        if (tmdbRes && tmdbRes.items.length > 0) {
          setDisplayName(tmdbRes.name || name);
          setItems(tmdbRes.items);
          return;
        }
        // Fallback to addon text search when TMDB yields no titles (matches QuernViewModel.openCastResults)
        const fallback = await searchAllAddons(name).catch(() => []);
        if (!alive) return;
        setItems(fallback);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [name, personId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1250,
        background: "rgba(0,0,0,0.78)",
        backdropFilter: "blur(8px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={displayName}
        style={{
          width: "min(980px, 95vw)",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--surface-solid, #121722)",
          border: "1px solid var(--q-border)",
          borderRadius: 20,
          overflow: "hidden",
          boxShadow: "0 26px 64px rgba(0,0,0,0.62)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 22px",
            borderBottom: "1px solid rgba(255,255,255,0.08)",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <User size={18} color="var(--q-focus-ring)" />
            <h2 className="q-serif-title" style={{ margin: 0, fontSize: 20 }}>
              {displayName}
            </h2>
          </div>
          <button
            type="button"
            className="q-btn"
            onClick={onClose}
            aria-label={strings.closeBtn}
            style={{ padding: "6px 10px" }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 20, overflowY: "auto", flex: 1 }}>
          {loading ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                padding: 48,
                opacity: 0.75,
              }}
            >
              <Loader2 size={20} className="spin" />
              <span>{strings.loadingCatalogs}</span>
            </div>
          ) : items.length === 0 ? (
            <div style={{ padding: 48, textAlign: "center", opacity: 0.65, fontSize: 14 }}>
              {strings.castTitlesEmpty}
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(152px, 1fr))",
                gap: 18,
              }}
            >
              {items.map((item) => (
                <PosterCard
                  key={`${item.mediaType}_${item.id}`}
                  item={item}
                  showRating={showRating}
                  showLabels={showLabels}
                  watched={item.mediaType === "movie" && watchedMovieIds.has(item.id)}
                  onClick={() => {
                    onClose();
                    onSelectMedia(item);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
