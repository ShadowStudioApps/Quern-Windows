export type AppThemePreset =
  | "RUBY"
  | "AMETHYST"
  | "AURORA"
  | "AMBER"
  | "EMERALD"
  | "ROSE_GOLD";

export interface CrystalThemeDef {
  id: AppThemePreset;
  slug: string;
  nameEn: string;
  nameAr: string;
  accent: string;
  focusRing: string;
  onAccent: string;
  background: string;
  surface: string;
  surfaceElevated: string;
  ambientGlow: string;
  gemHi: string;
  gemLo: string;
  borderTint: string;
  backgroundKey: string;
  iconVariant: string;
}

export const CRYSTAL_THEMES: CrystalThemeDef[] = [
  {
    id: "RUBY",
    slug: "ruby",
    nameEn: "Ruby",
    nameAr: "ياقوت أحمر",
    accent: "#FF4D6D",
    focusRing: "#FFD6DF",
    onAccent: "#070910",
    background: "#000000",
    surface: "#080304",
    surfaceElevated: "#170A0D",
    ambientGlow: "#5A1524",
    gemHi: "#FFD6DF",
    gemLo: "#A31432",
    borderTint: "transparent",
    backgroundKey: "crystal_ruby",
    iconVariant: "glossy",
  },
  {
    id: "AMETHYST",
    slug: "amethyst",
    nameEn: "Amethyst",
    nameAr: "جمشت",
    accent: "#C084FC",
    focusRing: "#F3E3FF",
    onAccent: "#070910",
    background: "#0C0A14",
    surface: "#0C0A14",
    surfaceElevated: "#1C1729",
    ambientGlow: "#43256B",
    gemHi: "#F3E3FF",
    gemLo: "#6B21A8",
    borderTint: "transparent",
    backgroundKey: "crystal_amethyst",
    iconVariant: "platinum",
  },
  {
    id: "AURORA",
    slug: "aurora",
    nameEn: "Aurora",
    nameAr: "الشفق",
    accent: "#3CE5C0",
    focusRing: "#D4FFF4",
    onAccent: "#070910",
    background: "#040B14",
    surface: "#040B14",
    surfaceElevated: "#0F1D2A",
    ambientGlow: "#14505A",
    gemHi: "#D4FFF4",
    gemLo: "#117A6B",
    borderTint: "transparent",
    backgroundKey: "crystal_aurora",
    iconVariant: "aurora",
  },
  {
    id: "AMBER",
    slug: "amber",
    nameEn: "Sunset",
    nameAr: "الغروب",
    accent: "#F2B84B",
    focusRing: "#FFF2C2",
    onAccent: "#070910",
    background: "#0E0805",
    surface: "#0E0805",
    surfaceElevated: "#24170D",
    ambientGlow: "#4C3319",
    gemHi: "#FFF2C2",
    gemLo: "#B87414",
    borderTint: "transparent",
    backgroundKey: "crystal_amber",
    iconVariant: "sunset",
  },
  {
    id: "EMERALD",
    slug: "emerald",
    nameEn: "Emerald",
    nameAr: "زمرد",
    accent: "#10B981",
    focusRing: "#D1FAE5",
    onAccent: "#070910",
    background: "#040E0A",
    surface: "#040E0A",
    surfaceElevated: "#10201A",
    ambientGlow: "#0E4A37",
    gemHi: "#D1FAE5",
    gemLo: "#047857",
    borderTint: "transparent",
    backgroundKey: "crystal_emerald",
    iconVariant: "emerald",
  },
  {
    id: "ROSE_GOLD",
    slug: "rosegold",
    nameEn: "Rose Gold",
    nameAr: "ذهبي وردي",
    accent: "#E4A898",
    focusRing: "#FFF0E6",
    onAccent: "#070910",
    background: "#110A0D",
    surface: "#110A0D",
    surfaceElevated: "#23181B",
    ambientGlow: "#5A362F",
    gemHi: "#FFF0E6",
    gemLo: "#94554A",
    borderTint: "transparent",
    backgroundKey: "crystal_rosegold",
    iconVariant: "rosegold",
  },
];

const THEME_BY_ID = new Map(CRYSTAL_THEMES.map((t) => [t.id, t]));

/**
 * Exact port of Android `AppThemePreset.fromStored(theme, accent)` (v1.16.x).
 * Returns null for unrecognized theme/accent combinations so callers can keep or default cleanly.
 */
export function fromStoredTheme(
  theme: string | null | undefined,
  accent?: string | null | undefined
): AppThemePreset | null {
  const key = theme?.trim().toUpperCase() ?? "";
  const current = THEME_BY_ID.has(key as AppThemePreset) ? (key as AppThemePreset) : null;
  const cleanAccent = accent?.trim() ?? "";
  const hasExplicitAccent =
    cleanAccent.length > 0 && cleanAccent.toUpperCase() !== "THEME_DEFAULT";

  if (current && ((key !== "AURORA" && key !== "EMERALD") || !hasExplicitAccent)) {
    return current;
  }

  let accentMatch: AppThemePreset | null = null;
  switch (cleanAccent.toUpperCase()) {
    case "CRIMSON":
      accentMatch = "RUBY";
      break;
    case "EMERALD":
      accentMatch = "EMERALD";
      break;
    case "OBSIDIAN_VIOLET":
    case "ICE_GRAY":
      accentMatch = "AMETHYST";
      break;
    case "OCEAN_BLUE":
    case "CYAN":
    case "SLATE_BLUE":
    case "AURORA_MINT":
      accentMatch = "AURORA";
      break;
    case "AMBER_GOLD":
    case "EMBER_ORANGE":
      accentMatch = "AMBER";
      break;
    default:
      accentMatch = null;
      break;
  }
  if (accentMatch) return accentMatch;

  switch (key) {
    case "ONYX":
    case "GLOSSY_BLACK":
    case "CRIMSON":
      return "RUBY";
    case "SLATE":
    case "LIGHT_DARK_BLUE":
    case "SAPPHIRE":
    case "OCEAN_BLUE":
    case "MIDNIGHT_CONSOLE":
    case "AURORA":
      return "AURORA";
    case "SILVER":
    case "LIGHT_GRAY":
    case "OBSIDIAN_VIOLET":
      return "AMETHYST";
    case "EMERALD":
      return "EMERALD";
    case "AMBER_GOLD":
    case "EMBER":
    case "SUNSET":
      return "AMBER";
    case "ROSEGOLD":
      return "ROSE_GOLD";
    default:
      return null;
  }
}

export function resolveThemePreset(
  raw: string | null | undefined,
  accent?: string | null | undefined
): AppThemePreset {
  return fromStoredTheme(raw, accent) ?? "RUBY";
}

/**
 * Exact port of Android `AppThemePreset.migrateBackgroundKey(key)`.
 * Maps retired crystal wallpaper keys to their 1.16.x replacements while leaving
 * current crystal keys, code-drawn backgrounds, custom image URLs, and null/blank untouched.
 */
export function migrateBackgroundKey(key: string | null | undefined): string | null | undefined {
  switch (key) {
    case "crystal_onyx":
      return "crystal_ruby";
    case "crystal_slate":
      return "crystal_aurora";
    case "crystal_silver":
      return "crystal_amethyst";
    case "crystal_sapphire":
      return "crystal_aurora";
    default:
      return key;
  }
}

export function getCrystalTheme(preset: string | null | undefined): CrystalThemeDef {
  return THEME_BY_ID.get(resolveThemePreset(preset)) ?? CRYSTAL_THEMES[0];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return [r, g, b];
}

export function applyThemeCssVars(themeId: AppThemePreset, amoledPureBlack: boolean): void {
  const def = getCrystalTheme(themeId);
  const root = document.documentElement;
  const [sr, sg, sb] = hexToRgb(def.surface);
  const [er, eg, eb] = hexToRgb(def.surfaceElevated);
  const [ar, ag, ab] = hexToRgb(def.accent);

  const isGlossy = def.id === "RUBY" && !amoledPureBlack;
  const surfAlpha = isGlossy ? 0.64 : 0.58;
  const elevAlpha = isGlossy ? 0.74 : 0.68;

  root.dataset.theme = def.slug;
  root.dataset.amoled = amoledPureBlack ? "true" : "false";

  root.style.setProperty("--q-bg", amoledPureBlack ? "#000000" : def.background);
  root.style.setProperty(
    "--q-surface",
    amoledPureBlack ? "#050505" : `rgba(${sr}, ${sg}, ${sb}, ${surfAlpha})`
  );
  root.style.setProperty(
    "--q-surface-strong",
    amoledPureBlack ? "#101010" : `rgba(${er}, ${eg}, ${eb}, ${elevAlpha})`
  );
  root.style.setProperty("--q-border", amoledPureBlack ? "#373737" : "rgba(255, 255, 255, 0.11)");
  root.style.setProperty("--q-border-tint", def.borderTint);
  root.style.setProperty("--q-border-strong", amoledPureBlack ? "#525252" : `rgba(${ar}, ${ag}, ${ab}, 0.48)`);
  root.style.setProperty("--q-accent", def.accent);
  root.style.setProperty("--q-focus-ring", def.focusRing);
  root.style.setProperty("--q-accent-ink", def.onAccent);
  root.style.setProperty("--q-ambient-glow", def.ambientGlow);
  root.style.setProperty("--q-gem-hi", def.gemHi);
  root.style.setProperty("--q-gem-lo", def.gemLo);
  root.style.setProperty("--q-accent-soft", `rgba(${ar}, ${ag}, ${ab}, 0.16)`);
}
