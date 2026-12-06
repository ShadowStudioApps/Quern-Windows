export type AppThemePreset = "ONYX" | "SLATE" | "SILVER" | "SAPPHIRE" | "AURORA" | "AMBER";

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
  backgroundKey: string;
  iconVariant: string;
  isGlossy: boolean;
  isMonochrome: boolean;
}

export const CRYSTAL_THEMES: CrystalThemeDef[] = [
  {
    id: "ONYX",
    slug: "onyx",
    nameEn: "Onyx",
    nameAr: "أونيكس",
    accent: "#989DA4",
    focusRing: "#D4D8DE",
    onAccent: "#070910",
    background: "#030303",
    surface: "#0b0c0e",
    surfaceElevated: "#101112",
    ambientGlow: "#32353A",
    backgroundKey: "crystal_onyx",
    iconVariant: "glossy",
    isGlossy: true,
    isMonochrome: true,
  },
  {
    id: "SLATE",
    slug: "slate",
    nameEn: "Slate",
    nameAr: "سليت",
    accent: "#9BB0CA",
    focusRing: "#CDDDF1",
    onAccent: "#070910",
    background: "#121C2B",
    surface: "#152133",
    surfaceElevated: "#1E2B3C",
    ambientGlow: "#344761",
    backgroundKey: "crystal_slate",
    iconVariant: "slate",
    isGlossy: false,
    isMonochrome: false,
  },
  {
    id: "SILVER",
    slug: "silver",
    nameEn: "Silver",
    nameAr: "فضي",
    accent: "#C4CBD4",
    focusRing: "#F1F4F7",
    onAccent: "#070910",
    background: "#181A1F",
    surface: "#1E2027",
    surfaceElevated: "#252830",
    ambientGlow: "#454953",
    backgroundKey: "crystal_silver",
    iconVariant: "platinum",
    isGlossy: false,
    isMonochrome: true,
  },
  {
    id: "SAPPHIRE",
    slug: "sapphire",
    nameEn: "Sapphire",
    nameAr: "ياقوت أزرق",
    accent: "#1FC1FB",
    focusRing: "#91DFFF",
    onAccent: "#070910",
    background: "#021743",
    surface: "#081F4C",
    surfaceElevated: "#102951",
    ambientGlow: "#114B82",
    backgroundKey: "crystal_sapphire",
    iconVariant: "ocean",
    isGlossy: false,
    isMonochrome: false,
  },
  {
    id: "AURORA",
    slug: "aurora",
    nameEn: "Aurora",
    nameAr: "الشفق",
    accent: "#9490EF",
    focusRing: "#C9C4FF",
    onAccent: "#070910",
    background: "#02051C",
    surface: "#0B0D29",
    surfaceElevated: "#141536",
    ambientGlow: "#213E5A",
    backgroundKey: "crystal_aurora",
    iconVariant: "aurora",
    isGlossy: false,
    isMonochrome: false,
  },
  {
    id: "AMBER",
    slug: "amber",
    nameEn: "Amber",
    nameAr: "كهرماني",
    accent: "#F5D195",
    focusRing: "#FFE9C6",
    onAccent: "#070910",
    background: "#0E0805",
    surface: "#180F08",
    surfaceElevated: "#24170D",
    ambientGlow: "#4C3319",
    backgroundKey: "crystal_amber",
    iconVariant: "sunset",
    isGlossy: false,
    isMonochrome: false,
  },
];

const THEME_BY_ID = new Map(CRYSTAL_THEMES.map((t) => [t.id, t]));

export function resolveThemePreset(raw: string | null | undefined): AppThemePreset {
  if (!raw) return "ONYX";
  const upper = raw.trim().toUpperCase();
  if (THEME_BY_ID.has(upper as AppThemePreset)) {
    return upper as AppThemePreset;
  }
  switch (upper) {
    case "GLOSSY_BLACK":
      return "ONYX";
    case "LIGHT_DARK_BLUE":
      return "SLATE";
    case "LIGHT_GRAY":
      return "SILVER";
    case "OCEAN_BLUE":
    case "MIDNIGHT_CONSOLE":
      return "SAPPHIRE";
    case "EMERALD":
    case "OBSIDIAN_VIOLET":
      return "AURORA";
    case "CRIMSON":
    case "AMBER_GOLD":
    case "EMBER":
      return "AMBER";
    default:
      return "ONYX";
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

  const isGlossy = def.id === "ONYX" && !amoledPureBlack;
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
  root.style.setProperty("--q-border-strong", amoledPureBlack ? "#525252" : `rgba(${ar}, ${ag}, ${ab}, 0.48)`);
  root.style.setProperty("--q-accent", def.accent);
  root.style.setProperty("--q-focus-ring", def.focusRing);
  root.style.setProperty("--q-accent-ink", def.onAccent);
  root.style.setProperty("--q-ambient-glow", def.ambientGlow);
  root.style.setProperty("--q-accent-soft", `rgba(${ar}, ${ag}, ${ab}, 0.16)`);
}
