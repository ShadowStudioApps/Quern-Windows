import React, { useMemo } from "react";
import { GemIconName, GEM_PUPIL, resolveGemIconColors } from "../data/gemIconColors";
import { AppThemePreset, getCrystalTheme } from "../data/themes";

export type { GemIconName };

const DOME_SHEEN = "M5.5 6.8A8.2 8.2 0 0 1 18.5 6.8C15.5 9.6 8.5 9.6 5.5 6.8Z";
const TILE_SHEEN =
  "M4.5 7.5C4.5 5 6.2 3.6 9 3.6H15C17.8 3.6 19.5 5 19.5 7.5V10.5C15 12 9 12 4.5 10.5V7.5Z";

function circlePath(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;
}

function rectPath(x: number, y: number, w: number, h: number, r: number): string {
  return (
    `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}` +
    `a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}` +
    `v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}Z`
  );
}

/**
 * Exact SVG port of Android `GemIcons.kt`.
 * - Smoked-glass body with one gem part coloured from (gemHi, accent, gemLo) while active.
 * - Inactive icons use identical greys in every theme.
 * - No glow, no blur, never mirrored in RTL.
 * - Memoized per (name, active, theme, size).
 */
export const GemIcon = React.memo(function GemIcon({
  name,
  active,
  theme,
  size = 20,
}: {
  name: GemIconName;
  active: boolean;
  theme: AppThemePreset | string;
  size?: number;
}) {
  const palette = getCrystalTheme(theme);
  const colors = useMemo(
    () => resolveGemIconColors(active, palette),
    [active, palette.gemHi, palette.accent, palette.gemLo]
  );

  const gid = useMemo(
    () => `gem-${name.toLowerCase()}-${active ? "a" : "i"}-${palette.slug}`,
    [name, active, palette.slug]
  );

  const glassId = `${gid}-glass`;
  const rimId = `${gid}-rim`;
  const gemId = `${gid}-gem`;
  const sheenId = `${gid}-sheen`;

  const bodyProps = {
    fill: `url(#${glassId})`,
    stroke: `url(#${rimId})`,
    strokeWidth: colors.bodyStrokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-gem-icon={name}
      data-active={active ? "true" : "false"}
      style={{ flexShrink: 0, display: "block", transform: "none", direction: "ltr" }}
    >
      <defs>
        <linearGradient id={glassId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={colors.glassTop} />
          <stop offset="1" stopColor={colors.glassBottom} />
        </linearGradient>
        <linearGradient id={rimId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={colors.rimTop} />
          <stop offset="0.5" stopColor={colors.rimMid} />
          <stop offset="1" stopColor={colors.rimBottom} />
        </linearGradient>
        <linearGradient id={gemId} x1="6" y1="6" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={colors.hi} />
          <stop offset="0.55" stopColor={colors.mid} />
          <stop offset="1" stopColor={colors.lo} />
        </linearGradient>
        <linearGradient id={sheenId} x1="2" y1="2" x2="16" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity={colors.sheenAlpha} />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>

      {name === "HOME" && (
        <>
          <path
            d="M10.8 3.2C11.5 2.6 12.5 2.6 13.2 3.2L19.8 8.9C20.4 9.4 20.8 10.2 20.8 11V18.2C20.8 19.7 19.6 21 18 21H6C4.4 21 3.2 19.7 3.2 18.2V11C3.2 10.2 3.6 9.4 4.2 8.9L10.8 3.2Z"
            {...bodyProps}
          />
          <path
            d="M12 3.4L19.8 10.1C15.5 11.4 8.5 11.4 4.2 10.1L12 3.4Z"
            fill={`url(#${sheenId})`}
          />
          <path d={rectPath(9.6, 13.2, 4.8, 7.2, 2.2)} fill={`url(#${gemId})`} />
        </>
      )}

      {name === "DISCOVER" && (
        <>
          <path d={circlePath(12, 12, 9)} {...bodyProps} />
          <path d={DOME_SHEEN} fill={`url(#${sheenId})`} />
          <path d="M16.1 7.9L13.7 13.7L10.3 10.3L16.1 7.9Z" fill={`url(#${gemId})`} />
          <path
            d="M7.9 16.1L13.7 13.7L10.3 10.3L7.9 16.1Z"
            fill={colors.rimMid}
            fillOpacity={active ? 0.85 : 0.45}
          />
          <path d={circlePath(12, 12, 1.15)} fill={GEM_PUPIL} />
        </>
      )}

      {name === "SEARCH" && (
        <>
          <path d={circlePath(10.6, 10.6, 7.2)} {...bodyProps} />
          <path d={circlePath(10.6, 10.6, 4.3)} fill="#0B0E15" />
          <path
            d={circlePath(10.6, 10.6, 4.3)}
            stroke={colors.rimMid}
            strokeWidth={0.7}
            strokeOpacity={0.35}
            strokeLinecap="butt"
          />
          <path
            d="M7.8 8.2A3.8 3.8 0 0 1 12.6 7.4"
            stroke="#FFFFFF"
            strokeWidth={1.1}
            strokeOpacity={active ? 0.65 : 0.25}
            strokeLinecap="round"
          />
          <path
            d="M15.8 15.8L20.3 20.3"
            stroke={`url(#${gemId})`}
            strokeWidth={2.7}
            strokeLinecap="round"
          />
        </>
      )}

      {name === "LIBRARY" && (
        <>
          <path
            d={rectPath(7.4, 3.2, 13.2, 14.2, 3.2)}
            fill={colors.glassBottom}
            stroke={colors.rimBottom}
            strokeWidth={1}
            strokeLinecap="butt"
          />
          <path d={rectPath(3.4, 6.4, 13.4, 14.4, 3.4)} {...bodyProps} />
          <path
            d="M4.2 9.4C4.2 7.7 5.5 6.8 7 6.8H13.4C14.9 6.8 16.2 7.7 16.2 9.4V11.8C12 13.2 8.2 13.2 4.2 11.8V9.4Z"
            fill={`url(#${sheenId})`}
          />
          <path
            d="M8.2 10.8C8.2 10.1 9 9.7 9.6 10.1L13.8 12.6C14.4 12.9 14.4 13.9 13.8 14.2L9.6 16.7C9 17.1 8.2 16.7 8.2 16V10.8Z"
            fill={`url(#${gemId})`}
          />
        </>
      )}

      {name === "SETTINGS" && (
        <>
          <path d={rectPath(3, 3, 18, 18, 6.2)} {...bodyProps} />
          <path d={TILE_SHEEN} fill={`url(#${sheenId})`} />
          <path d={circlePath(12, 12, 3.6)} fill={`url(#${gemId})`} />
          <path d={circlePath(12, 12, 1.4)} fill={GEM_PUPIL} />
        </>
      )}

      {name === "ACCOUNT" && (
        <>
          <path
            d="M4.2 18.8C4.8 15.4 7.8 13.6 12 13.6C16.2 13.6 19.2 15.4 19.8 18.8C20 19.8 19.2 20.6 18.2 20.6H5.8C4.8 20.6 4 19.8 4.2 18.8Z"
            {...bodyProps}
          />
          <path d={circlePath(12, 7.4, 3.9)} fill={`url(#${gemId})`} />
        </>
      )}

      {name === "PROFILE" && (
        <>
          <path
            d="M3.2 18.8C3.8 15.6 6.2 14 9.2 14C12.2 14 14.6 15.6 15.2 18.8C15.4 19.7 14.7 20.4 13.8 20.4H4.6C3.7 20.4 3 19.7 3.2 18.8Z"
            {...bodyProps}
          />
          <path d={circlePath(9.2, 8, 3.3)} fill={`url(#${gemId})`} />
          <path d={circlePath(16.8, 9, 2.5)} {...bodyProps} />
          <path
            d="M15.8 14.8C18.1 15 20.1 16.4 20.7 18.8C20.9 19.6 20.3 20.2 19.5 20.2H16.2"
            {...bodyProps}
          />
        </>
      )}

      {name === "ADDONS" && (
        <>
          <path
            d="M10.8 3.2C11.5 2.8 12.5 2.8 13.2 3.2L19.4 6.8C20.1 7.2 20.5 7.9 20.5 8.7V15.3C20.5 16.1 20.1 16.8 19.4 17.2L13.2 20.8C12.5 21.2 11.5 21.2 10.8 20.8L4.6 17.2C3.9 16.8 3.5 16.1 3.5 15.3V8.7C3.5 7.9 3.9 7.2 4.6 6.8L10.8 3.2Z"
            {...bodyProps}
          />
          <path d="M12 3.4L19.6 7.8L12 12.2L4.4 7.8Z" fill={`url(#${gemId})`} />
          <path
            d="M12 12.2V20.6"
            stroke={`url(#${rimId})`}
            strokeWidth={1.1}
            strokeLinecap="butt"
          />
        </>
      )}

      {name === "APPEARANCE" && (
        <>
          <path d={rectPath(3, 3, 18, 18, 6)} {...bodyProps} />
          <path d={TILE_SHEEN} fill={`url(#${sheenId})`} />
          <path
            d="M12 6.8C13.6 9 15.6 10.8 15.6 13.2C15.6 15.2 14 16.8 12 16.8C10 16.8 8.4 15.2 8.4 13.2C8.4 10.8 10.4 9 12 6.8Z"
            fill={`url(#${gemId})`}
          />
        </>
      )}

      {name === "LAYOUT" && (
        <>
          <path d={rectPath(3.2, 3.2, 7.8, 9.6, 2.4)} fill={`url(#${gemId})`} />
          <path d={rectPath(13, 3.2, 7.8, 6, 2.2)} {...bodyProps} />
          <path d={rectPath(13, 11.2, 7.8, 9.6, 2.4)} {...bodyProps} />
          <path d={rectPath(3.2, 14.8, 7.8, 6, 2.2)} {...bodyProps} />
        </>
      )}

      {name === "PLAYBACK" && (
        <>
          <path d={rectPath(2.8, 4.5, 18.4, 15, 4.2)} {...bodyProps} />
          <path
            d="M4 8.2C4 6.2 5.4 5 7.4 5H16.6C18.6 5 20 6.2 20 8.2V11C15.2 12.4 8.8 12.4 4 11V8.2Z"
            fill={`url(#${sheenId})`}
          />
          <path
            d="M9.6 8.8C9.6 8.1 10.4 7.7 11 8.1L15.8 11.1C16.4 11.5 16.4 12.5 15.8 12.9L11 15.9C10.4 16.3 9.6 15.9 9.6 15.2V8.8Z"
            fill={`url(#${gemId})`}
          />
        </>
      )}

      {name === "INTEGRATIONS" && (
        <>
          <path
            d="M9.2 10.6L14.8 7.8M9.2 13.4L14.8 16.2"
            stroke={`url(#${rimId})`}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
          <path d={circlePath(6.6, 12, 3.2)} fill={`url(#${gemId})`} />
          <path d={circlePath(17.4, 6.6, 2.8)} {...bodyProps} />
          <path d={circlePath(17.4, 17.4, 2.8)} {...bodyProps} />
        </>
      )}

      {name === "ADVANCED" && (
        <>
          <path
            d="M3.5 6.8H20.5M3.5 12H20.5M3.5 17.2H20.5"
            stroke={`url(#${rimId})`}
            strokeWidth={1.4}
            strokeLinecap="round"
          />
          <path d={circlePath(8.5, 6.8, 2.3)} {...bodyProps} />
          <path d={circlePath(15.5, 12, 2.5)} fill={`url(#${gemId})`} />
          <path d={circlePath(10.2, 17.2, 2.3)} {...bodyProps} />
        </>
      )}

      {name === "ABOUT" && (
        <>
          <path d={circlePath(12, 12, 9)} {...bodyProps} />
          <path d={DOME_SHEEN} fill={`url(#${sheenId})`} />
          <path d={circlePath(12, 7.8, 1.35)} fill={`url(#${gemId})`} />
          <path d={rectPath(10.9, 10.8, 2.2, 6.2, 1.1)} fill={`url(#${gemId})`} />
        </>
      )}
    </svg>
  );
});
