import type { AppIconOption } from "../data/appIcons";
import type { AudioLanguage } from "../data/seriesPreferences";
import { AppThemePreset } from "../data/themes";
import type { Lang } from "../i18n/strings";

export interface UserProfile {
  id: string;
  name: string;
  avatarColorHex: number;
  avatarKey: string | null;
  avatarUrl: string | null;
  backgroundKey: string | null;
  backgroundUrl: string | null;
  /** Salted PBKDF2-HMAC-SHA256 hash (`pbkdf2v1:...`) only; never a raw PIN. */
  pinCode?: string | null;
}

export interface CatalogExtraDef {
  name: string;
  isRequired: boolean;
  options: string[];
}

export interface CatalogDef {
  id: string;
  type: string;
  name: string;
  extra: CatalogExtraDef[];
}

export interface InstalledAddon {
  id: string;
  name: string;
  version: string;
  description: string;
  logo: string | null;
  manifestUrl: string;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  types: string[];
  supportsMeta: boolean;
  supportsStream: boolean;
  supportsSubtitles?: boolean;
  catalogs: CatalogDef[];
  unresolved?: boolean;
}

export interface MediaItem {
  id: string;
  mediaType: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  logoUrl: string | null;
  year: string | null;
  rating: string | null;
  description: string | null;
  genres: string[];
  imdbId?: string | null;
  rawType?: string | null;
}

export interface CatalogRow {
  rowId: string;
  title: string;
  addonName: string;
  mediaType: string;
  items: MediaItem[];
}

export interface EpisodeItem {
  id: string;
  title: string;
  season: number;
  episode: number;
  thumbnail: string | null;
  overview: string | null;
  released: string | null;
}

export interface MediaDetail {
  id: string;
  mediaType: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  logoUrl: string | null;
  year: string | null;
  rating: string | null;
  runtime: string | null;
  description: string | null;
  genres: string[];
  cast: string[];
  trailerUrl?: string | null;
  imdbId?: string | null;
  rawType?: string | null;
  episodes: EpisodeItem[];
}

export interface StreamSource {
  addonId: string;
  addonName: string;
  title: string;
  description: string;
  url: string | null;
  infoHash: string | null;
  fileIdx?: number | null;
  filename: string | null;
  sizeLabel: string | null;
  qualityBadge: string | null;
  origin?: "addon" | "plugin";
  suspectPlaceholder?: boolean;
}

export interface SubtitleTrack {
  id: string;
  url: string;
  lang: string;
  label: string;
  addonName: string;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface MpvTrackItem {
  id: number;
  trackType: string;
  title: string;
  lang: string;
  codec: string;
  selected: boolean;
  external: boolean;
}

export interface MpvChapterItem {
  startMs: number;
  endMs: number | null;
  title: string | null;
}

export interface MpvStateSnapshot {
  active: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  paused: boolean;
  buffering: boolean;
  eofReached: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  videoWidth: number;
  videoHeight: number;
  audioTracks: MpvTrackItem[];
  subTracks: MpvTrackItem[];
  chapters?: MpvChapterItem[];
  error: string | null;
}

export interface SubtitlePreferences {
  preferredLang: "ar" | "en" | "off";
  sizePx: number;
  color: string;
  backgroundStyle: "box" | "shadow" | "none";
  bottomOffsetPx: number;
}

export interface PlaybackPreferences {
  skipStepSec: number;
  autoPlayNextEpisode: boolean;
  defaultSpeed: number;
  preferredPlayer: "builtin" | "external";
  customExternalPlayerPath: string;
  skipIntroEnabled?: boolean;
  introDbLookupEnabled?: boolean;
  skipOutroEnabled?: boolean;
  nextEpisodeCountdownSec?: number;
  stillWatchingEnabled?: boolean;
  stillWatchingEpisodes?: number;
  seekPreviewImagesEnabled?: boolean;
  windowsMediaControls?: boolean;
  audioLanguage?: AudioLanguage;
}

export type NavigationStyle = "SIDEBAR_LEFT" | "SIDEBAR_COLLAPSED" | "TOP_BAR";
export type CardSizePreset = "compact" | "standard" | "large" | "xlarge";
export type CardShapePreset = "portrait" | "landscape" | "square";
export type CardCornerPreset = "sharp" | "rounded" | "extra_rounded";
export type ContinueWatchingSort = "recent" | "progress_desc" | "title_az";
export type ContinueWatchingAction = "open_details" | "resume_direct";

export interface HomePreferences {
  showHeroBanner: boolean;
  showContinueWatching: boolean;
  showPosterRatings: boolean;
  showPosterLabels: boolean;
  cardSize: CardSizePreset;
  cardShape: CardShapePreset;
  cardCorner: CardCornerPreset;
  continueWatchingSort: ContinueWatchingSort;
  continueWatchingAction: ContinueWatchingAction;
  hideEpisodeSpoilers?: boolean;
}

export interface CollectionFolder {
  id: string;
  title: string;
  source: "DISCOVER" | "CATALOG" | "LIST";
  sourceId: string;
  discoverBy?: "NETWORK" | "COMPANY" | "GENRE" | "KEYWORD" | null;
  mediaType?: "MOVIE" | "SERIES" | null;
  sort?: "POPULAR" | "NEWEST" | "TOP_RATED" | null;
  image?: string | null;
}

export interface HomeCollection {
  id: string;
  name: string;
  pinned: boolean;
  folders: CollectionFolder[];
}

export interface PluginItem {
  id: string;
  name: string;
  version: string;
  scriptUrl: string;
  sha256: string | null;
  types: string[];
  hosts: string[];
  enabled: boolean;
  order: number;
  consecutiveFailures: number;
  autoDisabled: boolean;
}

export interface PluginRepository {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestUrl: string;
  enabled: boolean;
  order: number;
  acceptedAt: number | null;
  updatedAt: number;
  plugins: PluginItem[];
  unresolved?: boolean;
}

export interface SourceMemoryEntry {
  key: string;
  addonId: string;
  qualityBadge: string | null;
  lastTitle: string;
  updatedAt: number;
}

export interface FavoriteItem {
  profileId: string;
  contentId: string;
  title: string;
  mediaType: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  year: string | null;
  rating: string | null;
  updatedAt: number;
}

export interface WatchProgressItem {
  profileId: string;
  contentId: string;
  title: string;
  mediaType: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  positionMs: number;
  durationMs: number;
  episodeId: string | null;
  episodeLabel: string | null;
  updatedAt: number;
}

export interface DesktopState {
  language: Lang;
  uiScalePercent: number;
  theme: AppThemePreset;
  appIcon: AppIconOption;
  amoledPureBlack: boolean;
  navigationStyle: NavigationStyle;
  sidebarAutoHide: boolean;
  activeProfileId: string;
  profiles: UserProfile[];
  addons: InstalledAddon[];
  hiddenCatalogKeys: string[];
  homeRowOrder: string[];
  collections: HomeCollection[];
  pluginsEnabled: boolean;
  pluginRepos: PluginRepository[];
  favorites: FavoriteItem[];
  progress: WatchProgressItem[];
  sourceMemory: SourceMemoryEntry[];
  codecMemory?: Record<string, { successes: number; failures: number; lastUpdatedAt: number }>;
  seriesPreferences?: Record<
    string,
    {
      audioLanguage?: string | null;
      audioLabel?: string | null;
      subtitleLanguage?: string | null;
      subtitleLabel?: string | null;
      subtitlesDisabled?: boolean | null;
      preferredAddonId?: string | null;
      updatedAt: number;
    }
  >;
  seriesSkipTimings?: Record<
    string,
    {
      recapStartMs?: number | null;
      recapEndMs?: number | null;
      introStartMs?: number | null;
      introEndMs?: number | null;
      outroFromEndMs?: number | null;
    }
  >;
  lastSyncAt: number;
  subtitlePrefs: SubtitlePreferences;
  playbackPrefs: PlaybackPreferences;
  homePrefs: HomePreferences;
}

export interface FreshStartOffer {
  generation: number;
  revisions: Record<string, number>;
}

export interface PublicAccountState {
  isSignedIn: boolean;
  email: string;
  userId: string;
  lastSyncAt: number;
  syncedAddonsCount: number;
  syncedProfilesCount: number;
  needsReauth?: boolean;
  keyMismatch?: boolean;
  freshStartOffer?: FreshStartOffer | null;
}

export interface AccountSyncResult {
  account: PublicAccountState;
  state: DesktopState;
  stateChanged?: boolean;
  sectionErrors?: string[];
}

export interface DesktopRuntimeInfo {
  appVersion: string;
  platform: string;
  dataDir: string;
  syncSection: string;
  detectedExternalPlayer: string | null;
}

export interface SafeModeState {
  earlyCrashCount: number;
  lastLaunchMs: number;
  lastCrashMs: number;
  safeModeActive: boolean;
  homeStableReached: boolean;
}

export interface CrashRecoverySnapshot {
  tab: string;
  detailId: string | null;
  detailType: string | null;
  crashedInDetails: boolean;
  pendingRestore: boolean;
}

export type AppTab = "home" | "discover" | "search" | "library" | "settings";

export const DEFAULT_SUBTITLE_PREFS: SubtitlePreferences = {
  preferredLang: "ar",
  sizePx: 28,
  color: "#ffffff",
  backgroundStyle: "box",
  bottomOffsetPx: 72,
};

export const DEFAULT_PLAYBACK_PREFS: PlaybackPreferences = {
  skipStepSec: 10,
  autoPlayNextEpisode: true,
  defaultSpeed: 1.0,
  preferredPlayer: "builtin",
  customExternalPlayerPath: "",
  skipIntroEnabled: true,
  introDbLookupEnabled: true,
  skipOutroEnabled: true,
  nextEpisodeCountdownSec: 10,
  stillWatchingEnabled: true,
  stillWatchingEpisodes: 3,
  seekPreviewImagesEnabled: true,
  windowsMediaControls: true,
  audioLanguage: "ORIGINAL",
};

export const DEFAULT_HOME_PREFS: HomePreferences = {
  showHeroBanner: true,
  showContinueWatching: true,
  showPosterRatings: true,
  showPosterLabels: true,
  cardSize: "standard",
  cardShape: "portrait",
  cardCorner: "rounded",
  continueWatchingSort: "recent",
  continueWatchingAction: "open_details",
  hideEpisodeSpoilers: false,
};

export const DEFAULT_DESKTOP_STATE: DesktopState = {
  language: "en",
  uiScalePercent: 100,
  theme: "RUBY",
  appIcon: "AMOLED",
  amoledPureBlack: false,
  navigationStyle: "SIDEBAR_LEFT",
  sidebarAutoHide: false,
  activeProfileId: "main",
  profiles: [
    {
      id: "main",
      name: "User",
      avatarColorHex: 0xff4f46e5,
      avatarKey: "astronaut",
      avatarUrl: null,
      backgroundKey: "crystal_ruby",
      backgroundUrl: null,
    },
  ],
  addons: [],
  hiddenCatalogKeys: [],
  homeRowOrder: [],
  collections: [],
  pluginsEnabled: true,
  pluginRepos: [],
  favorites: [],
  progress: [],
  sourceMemory: [],
  codecMemory: {},
  seriesPreferences: {},
  seriesSkipTimings: {},
  lastSyncAt: 0,
  subtitlePrefs: DEFAULT_SUBTITLE_PREFS,
  playbackPrefs: DEFAULT_PLAYBACK_PREFS,
  homePrefs: DEFAULT_HOME_PREFS,
};

export function hexToCss(argb: number): string {
  const rgb = argb & 0xffffff;
  return `#${rgb.toString(16).padStart(6, "0")}`;
}

export const hexNumberToCss = hexToCss;

export function normalizeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!isValidHttpsUrl(trimmed)) return null;
  return trimmed;
}

export function isValidHttpsUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith("https://")) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname.includes(".");
  } catch {
    return false;
  }
}

export function resolveDisplayImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("quernsrv://")) {
    return `http://quernsrv.localhost/${trimmed.slice("quernsrv://".length)}`;
  }
  return trimmed;
}

export function isServerStreamRef(url: string | null | undefined): boolean {
  return Boolean(url && url.trim().startsWith("quern-server://"));
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function upgradeTmdbBackdrop(url: string | null | undefined, minBucket = "w1280"): string | null {
  if (!url) return null;
  if (url.includes("image.tmdb.org/t/p/")) {
    return url.replace(/\/t\/p\/w(?:300|342|500|780)\//, `/t/p/${minBucket}/`);
  }
  return url;
}
