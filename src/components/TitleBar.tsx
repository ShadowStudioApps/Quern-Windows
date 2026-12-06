import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X } from "lucide-react";
import { AppThemePreset, getCrystalTheme } from "../data/themes";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function QuernBrandMark({
  size = 20,
  theme = "ONYX",
}: {
  size?: number;
  theme?: AppThemePreset;
}) {
  const def = getCrystalTheme(theme);
  const src = `/icons/prism_icon_${def.iconVariant}_foreground.png`;

  return (
    <span
      style={{
        position: "relative",
        width: size,
        height: size,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: Math.round(size * 0.26),
        overflow: "hidden",
        flexShrink: 0,
      }}
      aria-hidden="true"
    >
      <img
        src={src}
        alt=""
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          transform: "scale(2.15)",
          pointerEvents: "none",
        }}
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.display = "none";
        }}
      />
    </span>
  );
}

export function TitleBar({
  brand,
  theme = "ONYX",
  safeMode = false,
}: {
  brand: string;
  theme?: AppThemePreset;
  safeMode?: boolean;
}) {
  const minimize = () => {
    if (isTauri()) void getCurrentWindow().minimize();
  };
  const toggleMaximize = () => {
    if (isTauri()) void getCurrentWindow().toggleMaximize();
  };
  const close = () => {
    if (isTauri()) void getCurrentWindow().close();
  };

  return (
    <header className="q-titlebar">
      <div className="q-titlebar-drag" data-tauri-drag-region onDoubleClick={toggleMaximize}>
        <QuernBrandMark size={20} theme={theme} />
        <span className="q-brand-text" data-tauri-drag-region>
          {brand}
        </span>
        {safeMode && (
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: 999,
              background: "rgba(251, 191, 36, 0.18)",
              border: "1px solid rgba(251, 191, 36, 0.45)",
              color: "#FBBF24",
              letterSpacing: 0.6,
            }}
          >
            SAFE MODE
          </span>
        )}
      </div>
      <div className="q-win-controls">
        <button className="q-win-btn" onClick={minimize} title="Minimize" aria-label="Minimize">
          <Minus size={14} />
        </button>
        <button className="q-win-btn" onClick={toggleMaximize} title="Maximize" aria-label="Maximize">
          <Square size={12} />
        </button>
        <button className="q-win-btn close" onClick={close} title="Close" aria-label="Close">
          <X size={15} />
        </button>
      </div>
    </header>
  );
}
