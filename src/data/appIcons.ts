export type AppIconOption =
  | "SLATE_BLUE"
  | "LIGHT_GRAY"
  | "AMOLED"
  | "OCEAN_BLUE"
  | "AURORA_GRADIENT"
  | "SUNSET_GRADIENT"
  | "EMERALD"
  | "ROSE_GOLD";

export interface AppIconDef {
  key: AppIconOption;
  variant: string;
  labelEn: string;
  labelAr: string;
  foreground: string;
  background: string;
  banner: string;
}

export const DEFAULT_APP_ICON: AppIconOption = "AMOLED";

/** Exact order, keys and EN/AR names from Android `AppIconOption` in `AppSettings.kt`. */
export const APP_ICON_OPTIONS: AppIconDef[] = [
  {
    key: "SLATE_BLUE",
    variant: "slate",
    labelEn: "Slate",
    labelAr: "سليت",
    foreground: "/icons/prism_icon_slate_foreground.png",
    background: "/icons/prism_icon_slate_background.png",
    banner: "/icons/prism_tv_banner_slate.png",
  },
  {
    key: "LIGHT_GRAY",
    variant: "platinum",
    labelEn: "Amethyst",
    labelAr: "جمشت",
    foreground: "/icons/prism_icon_platinum_foreground.png",
    background: "/icons/prism_icon_platinum_background.png",
    banner: "/icons/prism_tv_banner_platinum.png",
  },
  {
    key: "AMOLED",
    variant: "glossy",
    labelEn: "Ruby",
    labelAr: "ياقوت أحمر",
    foreground: "/icons/prism_icon_glossy_foreground.png",
    background: "/icons/prism_icon_glossy_background.png",
    banner: "/icons/prism_tv_banner_glossy.png",
  },
  {
    key: "OCEAN_BLUE",
    variant: "ocean",
    labelEn: "Topaz",
    labelAr: "توباز",
    foreground: "/icons/prism_icon_ocean_foreground.png",
    background: "/icons/prism_icon_ocean_background.png",
    banner: "/icons/prism_tv_banner_ocean.png",
  },
  {
    key: "AURORA_GRADIENT",
    variant: "aurora",
    labelEn: "Aurora",
    labelAr: "الشفق",
    foreground: "/icons/prism_icon_aurora_foreground.png",
    background: "/icons/prism_icon_aurora_background.png",
    banner: "/icons/prism_tv_banner_aurora.png",
  },
  {
    key: "SUNSET_GRADIENT",
    variant: "sunset",
    labelEn: "Sunset",
    labelAr: "الغروب",
    foreground: "/icons/prism_icon_sunset_foreground.png",
    background: "/icons/prism_icon_sunset_background.png",
    banner: "/icons/prism_tv_banner_sunset.png",
  },
  {
    key: "EMERALD",
    variant: "emerald",
    labelEn: "Emerald",
    labelAr: "زمرد",
    foreground: "/icons/prism_icon_emerald_foreground.png",
    background: "/icons/prism_icon_emerald_background.png",
    banner: "/icons/prism_tv_banner_emerald.png",
  },
  {
    key: "ROSE_GOLD",
    variant: "rosegold",
    labelEn: "Rose Gold",
    labelAr: "ذهبي وردي",
    foreground: "/icons/prism_icon_rosegold_foreground.png",
    background: "/icons/prism_icon_rosegold_background.png",
    banner: "/icons/prism_tv_banner_rosegold.png",
  },
];

const APP_ICON_KEYS = new Set<string>(APP_ICON_OPTIONS.map((o) => o.key));

/** Normalizes any stored/synced/legacy icon key; unknown values fall back to `AMOLED` (Ruby). */
export function resolveAppIconOption(raw: string | null | undefined): AppIconOption {
  const upper = (raw ?? "").trim().toUpperCase();
  if (APP_ICON_KEYS.has(upper)) return upper as AppIconOption;
  return DEFAULT_APP_ICON;
}

export function getAppIconDef(raw: string | null | undefined): AppIconDef {
  const key = resolveAppIconOption(raw);
  return APP_ICON_OPTIONS.find((o) => o.key === key) ?? APP_ICON_OPTIONS[2];
}
