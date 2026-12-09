import React, { useEffect, useState } from "react";
import { Folder, Loader2, X } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import { CollectionFolder, MediaItem } from "../model/state";
import { fetchCollectionFolderItems } from "../data/storage";
import { PosterCard } from "./HomeView";

interface CollectionFolderModalProps {
  folder: CollectionFolder;
  showRating: boolean;
  showLabels: boolean;
  strings: QuernStrings;
  onClose: () => void;
  onSelectMedia: (item: MediaItem) => void;
}

export const CollectionFolderModal: React.FC<CollectionFolderModalProps> = ({
  folder,
  showRating,
  showLabels,
  strings,
  onClose,
  onSelectMedia,
}) => {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchCollectionFolderItems(
      folder.source,
      folder.sourceId,
      folder.discoverBy ?? "GENRE",
      folder.mediaType ?? "movie",
      folder.sort ?? "POPULAR"
    )
      .then((res) => {
        if (alive) setItems(res);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [folder]);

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
        zIndex: 1200,
        background: "rgba(0,0,0,0.75)",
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
        aria-label={folder.title}
        style={{
          width: "min(980px, 95vw)",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--surface-solid, #121722)",
          border: "1px solid var(--q-border)",
          borderRadius: 20,
          overflow: "hidden",
          boxShadow: "0 26px 64px rgba(0,0,0,0.6)",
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
            <Folder size={18} color="var(--q-focus-ring)" />
            <h2 className="q-serif-title" style={{ margin: 0, fontSize: 20 }}>
              {folder.title}
            </h2>
            <span style={{ fontSize: 11.5, color: "var(--q-text-muted)", textTransform: "uppercase" }}>
              {folder.source}
            </span>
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, padding: 48, opacity: 0.75 }}>
              <Loader2 size={20} className="spin" />
              <span>{strings.loadingCatalogs}</span>
            </div>
          ) : items.length === 0 ? (
            <div style={{ padding: 48, textAlign: "center", opacity: 0.65, fontSize: 14 }}>
              {strings.collectionFolderEmpty}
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
