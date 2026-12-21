import { useEffect } from "react";
import { Keyboard } from "lucide-react";
import { SHORTCUT_GROUPS } from "../data/shortcuts";
import { QuernStrings } from "../i18n/strings";

export function ShortcutsModal({
  strings,
  onClose,
}: {
  strings: QuernStrings;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const textFor = (key: string): string => {
    const rec = strings as unknown as Record<string, string>;
    return rec[key] ?? key;
  };

  return (
    <div
      className="q-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={strings.shortcutsTitle}
    >
      <div
        className="q-modal"
        style={{ width: 620, maxWidth: "92vw", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="q-modal-header" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Keyboard size={19} color="var(--q-accent)" />
          <h3 className="q-serif-title" style={{ fontSize: 19, margin: 0 }}>
            {strings.shortcutsTitle}
          </h3>
        </div>

        <div
          className="q-modal-body"
          style={{
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 18,
            paddingBlock: 6,
          }}
        >
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: 0.6,
                  color: "var(--q-accent)",
                }}
              >
                {textFor(group.titleKey)}
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
                  gap: 6,
                }}
              >
                {group.entries.map((entry) => (
                  <div
                    key={entry.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "8px 10px",
                      borderRadius: 10,
                      background: "rgba(255,255,255,0.04)",
                      border: "1px solid var(--q-border)",
                      fontSize: 12.5,
                      color: "#e2e8f0",
                    }}
                  >
                    <span>{textFor(entry.labelKey)}</span>
                    <span
                      dir="ltr"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {entry.keys.map((k, idx) => (
                        <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          {idx > 0 && (
                            <span style={{ fontSize: 10.5, color: "var(--q-text-muted)" }}>/</span>
                          )}
                          <kbd
                            style={{
                              minWidth: 24,
                              padding: "2px 6px",
                              borderRadius: 6,
                              background: "rgba(255,255,255,0.1)",
                              border: "1px solid rgba(255,255,255,0.18)",
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                              color: "#fff",
                              textAlign: "center",
                            }}
                          >
                            {k}
                          </kbd>
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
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
