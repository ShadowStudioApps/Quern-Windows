import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Image as ImageIcon } from "lucide-react";
import { BackgroundPreset, PROFILE_BACKGROUNDS, backgroundForKey } from "../data/backgrounds";
import { AppThemePreset } from "../data/themes";
import { QuernStrings } from "../i18n/strings";
import { UserProfile, normalizeHttpsUrl } from "../model/state";

const bakedDataUrlCache = new Map<string, string>();

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function cubic(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function bakeLightPaintingDataUrl(preset: BackgroundPreset, isTile: boolean): string {
  const key = `${preset.key}_${isTile ? "t" : "f"}`;
  const existing = bakedDataUrlCache.get(key);
  if (existing) return existing;

  const w = isTile ? 192 : 320;
  const h = isTile ? 128 : 180;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const strength = isTile ? 1.1 : 0.96;

  // Base vertical obsidian gradient
  const base = ctx.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, preset.baseTop);
  base.addColorStop(1, preset.baseBottom);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // Secondary atmospheric glow pool (bottom-right)
  const secRad = Math.max(w, h) * 0.7;
  const sec = ctx.createRadialGradient(w * 0.8, h * 0.78, 0, w * 0.8, h * 0.78, secRad);
  sec.addColorStop(0, hexToRgba(preset.secondary, Math.min(0.56, 0.44 * strength)));
  sec.addColorStop(0.5, hexToRgba(preset.secondary, Math.min(0.28, 0.18 * strength)));
  sec.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = sec;
  ctx.fillRect(0, 0, w, h);

  // Velvety optical light-painting ribbon via feathered radial dabs along cubic curve
  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate((preset.angleDeg * Math.PI) / 180);
  ctx.translate(-w * 0.5, -h * 0.5);

  const ry = h * preset.curveBias;
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = cubic(t, -w * 0.14, w * 0.24, w * 0.68, w * 1.14);
    const cy = cubic(t, ry + h * 0.22, ry - h * 0.26, ry + h * 0.36, ry - h * 0.1);
    const env = Math.max(0.18, Math.min(1, 4 * t * (1 - t)));
    const col = t < 0.5 ? preset.primary : preset.bloom;

    const outerR = h * (0.42 + 0.12 * env);
    const og = ctx.createRadialGradient(cx, cy, 0, cx, cy, outerR);
    og.addColorStop(0, hexToRgba(col, Math.min(0.22, 0.14 * env * strength)));
    og.addColorStop(0.45, hexToRgba(col, Math.min(0.11, 0.06 * env * strength)));
    og.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fill();

    const innerR = h * (0.14 + 0.05 * env);
    const ig = ctx.createRadialGradient(cx, cy, 0, cx, cy, innerR);
    ig.addColorStop(0, hexToRgba("#ffffff", Math.min(0.16, 0.1 * env * strength)));
    ig.addColorStop(0.45, hexToRgba(preset.bloom, Math.min(0.14, 0.08 * env * strength)));
    ig.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Focal bloom orb (upper-left)
  const bloomR = Math.max(w, h) * 0.52;
  const bloom = ctx.createRadialGradient(w * 0.2, h * 0.22, 0, w * 0.2, h * 0.22, bloomR);
  bloom.addColorStop(0, hexToRgba(preset.bloom, Math.min(0.36, 0.26 * strength)));
  bloom.addColorStop(0.5, hexToRgba(preset.primary, Math.min(0.15, 0.1 * strength)));
  bloom.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = bloom;
  ctx.fillRect(0, 0, w, h);

  // Subtle outer cinema vignette
  const vigR = Math.max(w, h) * 0.78;
  const vig = ctx.createRadialGradient(w * 0.5, h * 0.44, 0, w * 0.5, h * 0.44, vigR);
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, `rgba(0,0,0,${isTile ? 0.45 : 0.58})`);
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  const url = canvas.toDataURL("image/webp", 0.9);
  bakedDataUrlCache.set(key, url);
  return url;
}

export function ProfileBackgroundLayer({
  profile,
  presetOverride,
  theme = "RUBY",
  amoledPureBlack = false,
  safeMode = false,
  isTile = false,
}: {
  profile?: UserProfile | null;
  presetOverride?: BackgroundPreset;
  theme?: AppThemePreset;
  amoledPureBlack?: boolean;
  safeMode?: boolean;
  isTile?: boolean;
}) {
  const preset = presetOverride ?? backgroundForKey(profile?.backgroundKey, theme);
  const customUrl = presetOverride ? null : normalizeHttpsUrl(profile?.backgroundUrl);
  const [customFailed, setCustomFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [customUrl]);

  const dataUrl = useMemo(
    () => (preset.isCrystal ? "" : bakeLightPaintingDataUrl(preset, isTile)),
    [preset, isTile]
  );

  // AMOLED Pure Black or Safe Mode disables background art (unless rendering a picker tile)
  if (!isTile && (amoledPureBlack || safeMode)) {
    return (
      <div
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 0,
          background: amoledPureBlack ? "#000000" : "var(--q-bg)",
          pointerEvents: "none",
        }}
      />
    );
  }

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 0,
        overflow: "hidden",
        background: `linear-gradient(180deg, ${preset.baseTop}, ${preset.baseBottom})`,
        pointerEvents: "none",
      }}
    >
      {preset.isCrystal && preset.imageSrc ? (
        <>
          <img
            src={preset.imageSrc}
            alt=""
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: isTile
                ? `rgba(0, 0, 0, ${Math.max(0.2, (preset.dimAlpha ?? 0.62) - 0.34)})`
                : `rgba(0, 0, 0, ${preset.dimAlpha ?? 0.62})`,
            }}
          />
        </>
      ) : (
        dataUrl && (
          <img
            src={dataUrl}
            alt=""
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        )
      )}
      {customUrl && !customFailed && (
        <>
          <img
            src={customUrl}
            alt=""
            onError={() => setCustomFailed(true)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "cover",
            }}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: isTile
                ? "radial-gradient(circle at 50% 45%, rgba(5,7,12,0.34), rgba(5,7,12,0.70))"
                : "radial-gradient(circle at 50% 45%, rgba(5,7,12,0.52), rgba(5,7,12,0.84))",
            }}
          />
        </>
      )}
    </div>
  );
}

export function ProfileBackgroundPicker({
  selectedKey,
  customUrl,
  strings,
  onSelectPreset,
  onApplyCustomUrl,
}: {
  selectedKey: string | null;
  customUrl: string | null;
  strings: QuernStrings;
  onSelectPreset: (key: string) => void;
  onApplyCustomUrl: (url: string | null) => void;
}) {
  const activeKey = backgroundForKey(selectedKey).key;
  const validCustomUrl = normalizeHttpsUrl(customUrl);
  const [draft, setDraft] = useState(validCustomUrl ?? "");
  const [error, setError] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(validCustomUrl ?? "");
    setError(false);
  }, [validCustomUrl]);

  const applyDraft = () => {
    if (!draft.trim()) {
      setError(false);
      onApplyCustomUrl(null);
      return;
    }
    const clean = normalizeHttpsUrl(draft);
    if (clean) {
      setError(false);
      onApplyCustomUrl(clean);
    } else {
      setError(true);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div
        ref={rowRef}
        style={{
          display: "flex",
          gap: 12,
          overflowX: "auto",
          padding: "4px 2px 10px",
        }}
      >
        {PROFILE_BACKGROUNDS.map((preset) => {
          const chosen = !validCustomUrl && preset.key === activeKey;
          return (
            <button
              key={preset.key}
              onClick={() => onSelectPreset(preset.key)}
              style={{
                position: "relative",
                width: 164,
                height: 102,
                flexShrink: 0,
                borderRadius: 14,
                overflow: "hidden",
                border: chosen ? "2px solid #ffffff" : "1px solid rgba(255,255,255,0.16)",
                boxShadow: chosen ? "0 0 0 2px rgba(255,255,255,0.18)" : "none",
                textAlign: "start",
              }}
            >
              <ProfileBackgroundLayer presetOverride={preset} isTile />
              <div
                style={{
                  position: "absolute",
                  insetInline: 0,
                  bottom: 0,
                  padding: "16px 10px 7px",
                  background: "linear-gradient(180deg, transparent, rgba(0,0,0,0.82))",
                  fontSize: 12.5,
                  fontWeight: chosen ? 700 : 600,
                  color: "#fff",
                }}
              >
                {strings.bgNames[preset.key] ?? preset.key}
              </div>
              {chosen && (
                <span className="q-check-badge" style={{ top: 7, bottom: "auto", insetInlineEnd: 7 }}>
                  <Check size={12} strokeWidth={3} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        style={{
          background: "rgba(9,11,17,0.72)",
          border: "1px solid rgba(255,255,255,0.1)",
          borderRadius: 14,
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <ImageIcon size={17} color="#94a3b8" />
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{strings.customBgTitle}</div>
            <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{strings.customUrlPrivacy}</div>
          </div>
        </div>
        <input
          className="q-input"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") applyDraft();
          }}
          placeholder="https://example.com/backdrop.jpg"
        />
        {error && <div style={{ fontSize: 11.5, color: "#f87171" }}>{strings.customUrlInvalid}</div>}
        <div style={{ display: "flex", gap: 8 }}>
          <button className="q-btn primary" onClick={applyDraft}>
            {strings.customUrlApply}
          </button>
          {(validCustomUrl || draft) && (
            <button
              className="q-btn"
              onClick={() => {
                setDraft("");
                setError(false);
                onApplyCustomUrl(null);
              }}
            >
              {strings.customUrlClear}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
