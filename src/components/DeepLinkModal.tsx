import { useState } from "react";
import { AlertTriangle, Link2, PackagePlus } from "lucide-react";
import { AddonLinkPreview, DeepLinkAction } from "../data/deepLinkPolicy";
import { deepLinkInstallAddon, deepLinkPreviewAddon } from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import { DesktopState } from "../model/state";

export function DeepLinkModal({
  action,
  strings,
  onInstalled,
  onClose,
}: {
  action: DeepLinkAction;
  strings: QuernStrings;
  onInstalled: (nextState: DesktopState) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AddonLinkPreview | null>(null);

  if (action.kind !== "addon_manifest") {
    const body =
      action.kind === "ignored"
        ? strings.deepLinkUnsupportedMsg
        : strings.deepLinkRejectedMsg;
    return (
      <div className="q-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
        <div className="q-modal" style={{ width: 460, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
          <div
            className="q-modal-header"
            style={{ display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 10 }}
          >
            <AlertTriangle size={18} color="#fbbf24" />
            <h3 className="q-serif-title" style={{ fontSize: 18, margin: 0 }}>
              {strings.deepLinkNoticeTitle}
            </h3>
          </div>
          <div className="q-modal-body" style={{ fontSize: 13.5, lineHeight: 1.6, color: "#cbd5e1" }}>
            {body}
          </div>
          <div className="q-modal-footer" style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="q-btn primary" onClick={onClose}>
              {strings.closeBtn}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleFetchPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await deepLinkPreviewAddon(action.manifestUrl);
      setPreview(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleInstall = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await deepLinkInstallAddon(action.manifestUrl);
      onInstalled(next);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="q-modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div className="q-modal" style={{ width: 540, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
        <div
          className="q-modal-header"
          style={{ display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 10 }}
        >
          {preview ? (
            <PackagePlus size={19} color="var(--q-accent)" />
          ) : (
            <Link2 size={19} color="var(--q-accent)" />
          )}
          <h3 className="q-serif-title" style={{ fontSize: 19, margin: 0 }}>
            {strings.deepLinkAddonTitle}
          </h3>
        </div>

        <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 13.5, lineHeight: 1.55, color: "#cbd5e1" }}>
            {preview ? strings.deepLinkConfirmInstallBody : strings.deepLinkConfirmFetchBody}
          </div>

          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              background: "rgba(255,255,255,0.04)",
              border: "1px solid var(--q-border)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>
              {strings.deepLinkHostLabel}
            </div>
            <div dir="ltr" style={{ fontSize: 14, fontWeight: 700, color: "#fff" }}>
              {action.host}
            </div>
            <div style={{ fontSize: 11.5, color: "var(--q-text-muted)", marginTop: 4 }}>
              {strings.deepLinkUrlLabel}
            </div>
            <div
              dir="ltr"
              style={{
                fontSize: 12,
                color: "#cbd5e1",
                wordBreak: "break-all",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              }}
            >
              {action.manifestUrl}
            </div>
          </div>

          {preview && (
            <div
              style={{
                padding: "12px 14px",
                borderRadius: 10,
                background: "var(--q-accent-soft)",
                border: "1px solid var(--q-border-strong)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>
                {preview.name}{" "}
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--q-text-muted)" }}>
                  v{preview.version}
                </span>
              </div>
              {preview.description && (
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: "#e2e8f0" }}>
                  {preview.description}
                </div>
              )}
            </div>
          )}

          {error && (
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "#fca5a5" }}>{error}</div>
          )}
        </div>

        <div className="q-modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button type="button" className="q-btn" disabled={busy} onClick={onClose}>
            {strings.cancelBtn}
          </button>
          {!preview ? (
            <button
              type="button"
              className="q-btn primary"
              disabled={busy}
              onClick={() => void handleFetchPreview()}
            >
              {busy ? strings.loadingCatalogs : strings.deepLinkPreviewBtn}
            </button>
          ) : (
            <button
              type="button"
              className="q-btn primary"
              disabled={busy}
              onClick={() => void handleInstall()}
            >
              {busy ? strings.loadingCatalogs : strings.deepLinkInstallBtn}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
