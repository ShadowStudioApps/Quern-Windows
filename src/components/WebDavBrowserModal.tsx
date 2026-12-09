import React, { useEffect, useState } from "react";
import { ArrowLeft, Folder, Film, Loader2, X } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import { serversBrowseWebdav, WebDavEntry } from "../data/storage";

interface WebDavBrowserModalProps {
  serverId: string;
  serverName: string;
  strings: QuernStrings;
  onClose: () => void;
  onPlayVideo: (entry: WebDavEntry, serverName: string) => void;
}

export const WebDavBrowserModal: React.FC<WebDavBrowserModalProps> = ({
  serverId,
  serverName,
  strings,
  onClose,
  onPlayVideo,
}) => {
  const [stack, setStack] = useState<Array<{ label: string; path: string | null }>>([
    { label: serverName, path: null },
  ]);
  const [entries, setEntries] = useState<WebDavEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const current = stack[stack.length - 1];

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    serversBrowseWebdav(serverId, current.path)
      .then((list) => {
        if (!alive) return;
        setEntries(list);
      })
      .catch((e) => {
        if (!alive) return;
        setError(String(e));
        setEntries([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [serverId, current.path]);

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

  const openFolder = (entry: WebDavEntry) => {
    setStack((prev) => [...prev, { label: entry.name, path: entry.path }]);
  };

  const goUp = () => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  return (
    <div
      className="modal-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(0,0,0,0.72)",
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
        aria-label={serverName}
        style={{
          width: "min(720px, 94vw)",
          maxHeight: "82vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--surface-solid, #141922)",
          border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
          borderRadius: 18,
          overflow: "hidden",
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid rgba(255,255,255,0.08)",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            {stack.length > 1 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={goUp}
                title={strings.webdavUpFolder}
                style={{ padding: "6px 10px" }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 16, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {current.label}
              </div>
              <div style={{ fontSize: 12, opacity: 0.65, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {stack.map((s) => s.label).join(" / ")}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-secondary"
            onClick={onClose}
            aria-label={strings.closeBtn}
            style={{ padding: "6px 10px" }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, overflowY: "auto", flex: 1 }}>
          {loading ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, padding: 36, opacity: 0.75 }}>
              <Loader2 size={18} className="spin" />
              <span>{strings.loadingCatalogs}</span>
            </div>
          ) : error ? (
            <div style={{ padding: 16, borderRadius: 12, background: "rgba(239,68,68,0.14)", color: "#fca5a5", fontSize: 13 }}>
              {error}
            </div>
          ) : entries.length === 0 ? (
            <div style={{ padding: 32, textAlign: "center", opacity: 0.65, fontSize: 14 }}>
              {strings.webdavEmptyFolder}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {entries.map((entry) => (
                <button
                  key={entry.itemId || entry.path}
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    if (entry.isDirectory) {
                      openFolder(entry);
                    } else if (entry.isVideo) {
                      onPlayVideo(entry, serverName);
                    }
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    justifyContent: "flex-start",
                    padding: "11px 14px",
                    textAlign: "start",
                    width: "100%",
                    borderRadius: 12,
                  }}
                >
                  {entry.isDirectory ? (
                    <Folder size={18} style={{ color: "var(--accent, #60a5fa)", flexShrink: 0 }} />
                  ) : (
                    <Film size={18} style={{ color: "#34d399", flexShrink: 0 }} />
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                    {entry.name}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
