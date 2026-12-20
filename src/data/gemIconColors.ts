export type GemIconName =
  | "HOME"
  | "DISCOVER"
  | "SEARCH"
  | "LIBRARY"
  | "SETTINGS"
  | "ACCOUNT"
  | "PROFILE"
  | "ADDONS"
  | "APPEARANCE"
  | "LAYOUT"
  | "PLAYBACK"
  | "INTEGRATIONS"
  | "ADVANCED"
  | "ABOUT";

export const GEM_INACTIVE_HI = "#CBD5E1";
export const GEM_INACTIVE_MID = "#7C879C";
export const GEM_INACTIVE_LO = "#475569";
export const GEM_PUPIL = "#0E121A";

export interface GemPaletteSlice {
  gemHi: string;
  accent: string;
  gemLo: string;
}

export interface GemResolvedColors {
  hi: string;
  mid: string;
  lo: string;
  glassTop: string;
  glassBottom: string;
  rimTop: string;
  rimMid: string;
  rimBottom: string;
  sheenAlpha: number;
  bodyStrokeWidth: number;
}

/** Exact colour rules from Android `GemIcons.kt`. Inactive icons are identical in every theme. */
export function resolveGemIconColors(
  active: boolean,
  palette: GemPaletteSlice
): GemResolvedColors {
  return {
    hi: active ? palette.gemHi : GEM_INACTIVE_HI,
    mid: active ? palette.accent : GEM_INACTIVE_MID,
    lo: active ? palette.gemLo : GEM_INACTIVE_LO,
    glassTop: active ? "#2C374A" : "#202632",
    glassBottom: active ? "#111620" : "#0E121A",
    rimTop: active ? "#FFFFFF" : "#94A3B8",
    rimMid: active ? "#CBD5E1" : "#526075",
    rimBottom: active ? "#64748B" : "#2E3748",
    sheenAlpha: active ? 0.2 : 0.1,
    bodyStrokeWidth: active ? 1.25 : 1,
  };
}
