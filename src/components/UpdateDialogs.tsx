import { AlertTriangle, Download, Sparkles } from "lucide-react";
import {
  formatUpdateBytes,
  parseReleaseEntries,
  ReleaseNotesEntry,
  UpdateErrorKind,
  UpdateProgressSnapshot,
} from "../data/updatePolicy";
import { QuernStrings } from "../i18n/strings";

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  let out = template;
  for (const [key, val] of Object.entries(vars)) {
    out = out.split(`{${key}}`).join(String(val));
  }
  return out;
}

export function getUpdateErrorMessage(kind: UpdateErrorKind | null, strings: QuernStrings): string {
  switch (kind) {
    case "size_mismatch":
      return strings.updateErrorSizeMismatch;
    case "digest_mismatch":
      return strings.updateErrorDigestMismatch;
    case "invalid_host":
      return strings.updateErrorInvalidHost;
    case "installer_unavailable":
      return strings.updateErrorInstallerUnavailable;
    default:
      return strings.updateErrorDownloadFailed;
  }
}

export function WhatsNewDialog({
  version,
  entries,
  strings,
  primaryLabel,
  secondaryLabel,
  onPrimary,
  onSecondary,
  onClose,
}: {
  version: string;
  entries: ReleaseNotesEntry[];
  strings: QuernStrings;
  primaryLabel: string;
  secondaryLabel?: string;
  onPrimary: () => void;
  onSecondary?: () => void;
  onClose: () => void;
}) {
  const sections = parseReleaseEntries(entries);

  return (
    <div className="q-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="q-modal" style={{ width: 560, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="q-modal-header" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Sparkles size={18} color="var(--q-accent)" />
          <h3 className="q-serif-title" style={{ fontSize: 19, margin: 0 }}>
            {formatTemplate(strings.updateWhatsNewTitle, { version })}
          </h3>
        </div>

        <div
          className="q-modal-body"
          style={{
            maxHeight: 380,
            overflowY: "auto",
            background: "rgba(0,0,0,0.28)",
            border: "1px solid var(--q-border)",
            borderRadius: 12,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {sections.length === 0 ? (
            <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>
              {strings.updateWhatsNewEmpty}
            </div>
          ) : (
            sections.map((section, sIdx) => (
              <div
                key={`${section.version}_${sIdx}`}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  paddingTop: sIdx > 0 ? 10 : 0,
                  borderTop: sIdx > 0 ? "1px solid var(--q-border)" : undefined,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 14, fontWeight: 700, color: "#fff" }}>
                    v{section.version}
                  </span>
                  {section.publishedDateText && (
                    <span style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>
                      {section.publishedDateText}
                    </span>
                  )}
                  {section.isPrerelease && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        padding: "2px 7px",
                        borderRadius: 999,
                        background: "rgba(251,191,36,0.16)",
                        color: "#fbbf24",
                        border: "1px solid rgba(251,191,36,0.35)",
                      }}
                    >
                      {strings.updatePrereleaseBadge}
                    </span>
                  )}
                </div>
                {section.blocks.map((block, bIdx) => (
                  <div
                    key={bIdx}
                    style={{
                      fontSize: block.kind === "heading" ? 13.5 : 13,
                      lineHeight: 1.55,
                      color: block.kind === "heading" ? "#fff" : "#cbd5e1",
                      fontWeight: block.kind === "heading" ? 700 : 400,
                      paddingInlineStart: block.kind === "bullet" ? 12 : 0,
                    }}
                  >
                    {block.kind === "bullet" && (
                      <span style={{ marginInlineEnd: 6, color: "var(--q-accent)" }}>•</span>
                    )}
                    {block.spans.map((sp, spIdx) =>
                      sp.bold ? (
                        <strong key={spIdx} style={{ color: "#fff" }}>
                          {sp.text}
                        </strong>
                      ) : (
                        <span key={spIdx}>{sp.text}</span>
                      )
                    )}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="q-modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          {secondaryLabel && onSecondary && (
            <button type="button" className="q-btn" onClick={onSecondary}>
              {secondaryLabel}
            </button>
          )}
          <button type="button" className="q-btn primary" onClick={onPrimary}>
            {primaryLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function UpdateInstallConfirmDialog({
  version,
  strings,
  onConfirm,
  onLater,
}: {
  version: string;
  strings: QuernStrings;
  onConfirm: () => void;
  onLater: () => void;
}) {
  return (
    <div className="q-modal-backdrop" onClick={onLater} role="dialog" aria-modal="true">
      <div className="q-modal" style={{ width: 480, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="q-modal-header" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Download size={18} color="var(--q-accent)" />
          <h3 className="q-serif-title" style={{ fontSize: 19, margin: 0 }}>
            {formatTemplate(strings.updateInstallConfirmTitle, { version })}
          </h3>
        </div>

        <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: "#cbd5e1" }}>
            {strings.updateInstallConfirmBody}
          </p>
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 10,
              background: "rgba(251,191,36,0.1)",
              border: "1px solid rgba(251,191,36,0.3)",
              fontSize: 12.5,
              lineHeight: 1.55,
              color: "#fde68a",
            }}
          >
            <AlertTriangle size={16} color="#fbbf24" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{strings.updateSmartScreenNote}</span>
          </div>
        </div>

        <div className="q-modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button type="button" className="q-btn" onClick={onLater}>
            {strings.updateLaterBtn}
          </button>
          <button type="button" className="q-btn primary" onClick={onConfirm}>
            {strings.updateInstallNowBtn}
          </button>
        </div>
      </div>
    </div>
  );
}

export function UpdateDownloadProgressBar({
  download,
  strings,
}: {
  download: UpdateProgressSnapshot;
  strings: QuernStrings;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(download.progress * 100)));
  const sizeText =
    download.totalBytes > 0
      ? `${formatUpdateBytes(download.downloadedBytes)} / ${formatUpdateBytes(download.totalBytes)}`
      : formatUpdateBytes(download.downloadedBytes);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--q-focus-ring)" }}>
        {formatTemplate(strings.updateDownloadingLabel, { pct, size: sizeText })}
      </div>
      <div
        style={{
          height: 8,
          borderRadius: 999,
          overflow: "hidden",
          background: "rgba(255,255,255,0.1)",
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${pct}%`,
            borderRadius: 999,
            background: "var(--q-accent)",
            transition: "width 120ms linear",
          }}
        />
      </div>
    </div>
  );
}
