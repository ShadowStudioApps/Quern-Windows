import { AppThemePreset, getCrystalTheme } from "./themes";

export interface BackgroundPreset {
  key: string;
  isCrystal?: boolean;
  imageSrc?: string;
  dimAlpha?: number;
  baseTop: string;
  baseBottom: string;
  primary: string;
  secondary: string;
  bloom: string;
  angleDeg: number;
  curveBias: number;
}

export const CRYSTAL_BACKGROUNDS: BackgroundPreset[] = [
  {
    key: "crystal_ruby",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_ruby_land.webp",
    dimAlpha: 0.62,
    baseTop: "#170A0D",
    baseBottom: "#000000",
    primary: "#5A1524",
    secondary: "#170A0D",
    bloom: "#FF4D6D",
    angleDeg: -16,
    curveBias: 0.3,
  },
  {
    key: "crystal_amethyst",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_amethyst_land.webp",
    dimAlpha: 0.62,
    baseTop: "#1C1729",
    baseBottom: "#0C0A14",
    primary: "#43256B",
    secondary: "#1C1729",
    bloom: "#C084FC",
    angleDeg: -14,
    curveBias: 0.32,
  },
  {
    key: "crystal_aurora",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_aurora_land.webp",
    dimAlpha: 0.62,
    baseTop: "#0F1D2A",
    baseBottom: "#040B14",
    primary: "#14505A",
    secondary: "#0F1D2A",
    bloom: "#3CE5C0",
    angleDeg: 18,
    curveBias: 0.24,
  },
  {
    key: "crystal_amber",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_amber_land.webp",
    dimAlpha: 0.62,
    baseTop: "#0E0805",
    baseBottom: "#060302",
    primary: "#4C3319",
    secondary: "#24170D",
    bloom: "#F2B84B",
    angleDeg: -22,
    curveBias: 0.34,
  },
  {
    key: "crystal_emerald",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_emerald_land.webp",
    dimAlpha: 0.62,
    baseTop: "#10201A",
    baseBottom: "#040E0A",
    primary: "#0E4A37",
    secondary: "#10201A",
    bloom: "#10B981",
    angleDeg: 14,
    curveBias: 0.26,
  },
  {
    key: "crystal_rosegold",
    isCrystal: true,
    imageSrc: "/backgrounds/bg_rosegold_land.webp",
    dimAlpha: 0.62,
    baseTop: "#23181B",
    baseBottom: "#110A0D",
    primary: "#5A362F",
    secondary: "#23181B",
    bloom: "#E4A898",
    angleDeg: -18,
    curveBias: 0.28,
  },
];

export const LIGHT_PAINTING_BACKGROUNDS: BackgroundPreset[] = [
  {
    key: "midnight",
    baseTop: "#0a0d14",
    baseBottom: "#050609",
    primary: "#284266",
    secondary: "#1a2a42",
    bloom: "#34527a",
    angleDeg: -18,
    curveBias: 0.28,
  },
  {
    key: "ember",
    baseTop: "#140907",
    baseBottom: "#070404",
    primary: "#e86a28",
    secondary: "#a82b42",
    bloom: "#f59e42",
    angleDeg: -24,
    curveBias: 0.34,
  },
  {
    key: "aurora",
    baseTop: "#061116",
    baseBottom: "#04070c",
    primary: "#10b981",
    secondary: "#4f46e5",
    bloom: "#22d3ee",
    angleDeg: 16,
    curveBias: 0.22,
  },
  {
    key: "orchid",
    baseTop: "#130815",
    baseBottom: "#060409",
    primary: "#db2777",
    secondary: "#7c3aed",
    bloom: "#f472b6",
    angleDeg: -14,
    curveBias: 0.4,
  },
  {
    key: "tide",
    baseTop: "#050e1a",
    baseBottom: "#03070d",
    primary: "#0ea5e9",
    secondary: "#0f766e",
    bloom: "#38bdf8",
    angleDeg: 10,
    curveBias: 0.3,
  },
  {
    key: "dune",
    baseTop: "#140f09",
    baseBottom: "#070504",
    primary: "#d99b38",
    secondary: "#9a4e2c",
    bloom: "#f2c97d",
    angleDeg: -8,
    curveBias: 0.45,
  },
  {
    key: "nebula",
    baseTop: "#0c081a",
    baseBottom: "#05040a",
    primary: "#8b5cf6",
    secondary: "#2563eb",
    bloom: "#c084fc",
    angleDeg: 22,
    curveBias: 0.32,
  },
  {
    key: "monsoon",
    baseTop: "#0a1016",
    baseBottom: "#05080b",
    primary: "#64748b",
    secondary: "#0891b2",
    bloom: "#94a3b8",
    angleDeg: -32,
    curveBias: 0.25,
  },
  {
    key: "obsidian",
    baseTop: "#07080b",
    baseBottom: "#020204",
    primary: "#525866",
    secondary: "#272b35",
    bloom: "#8d95a5",
    angleDeg: -16,
    curveBias: 0.35,
  },
];

export const PROFILE_BACKGROUNDS: BackgroundPreset[] = [
  ...CRYSTAL_BACKGROUNDS,
  ...LIGHT_PAINTING_BACKGROUNDS,
];

const BG_BY_KEY = new Map(PROFILE_BACKGROUNDS.map((b) => [b.key, b]));

export function backgroundForKey(
  key: string | null | undefined,
  themeId: AppThemePreset = "RUBY"
): BackgroundPreset {
  if (!key) {
    const theme = getCrystalTheme(themeId);
    return BG_BY_KEY.get(theme.backgroundKey) ?? CRYSTAL_BACKGROUNDS[0];
  }
  return BG_BY_KEY.get(key) ?? LIGHT_PAINTING_BACKGROUNDS[0];
}
