import { DE_STRINGS } from "./locales/de.ts";
import { ES_STRINGS } from "./locales/es.ts";
import { FR_STRINGS } from "./locales/fr.ts";
import { PT_STRINGS } from "./locales/pt.ts";
import { RU_STRINGS } from "./locales/ru.ts";
import { TR_STRINGS } from "./locales/tr.ts";

export type Lang = "system" | "ar" | "en" | "fr" | "es" | "de" | "tr" | "ru" | "pt";
export type EffectiveLang = Exclude<Lang, "system">;

export interface AppLanguageDef {
  id: Lang;
  androidEnum: string;
  label: string;
  isRtl: boolean;
}

/** Exact match to Android `AppLanguage` enum in `AppSettings.kt`. Only Arabic is RTL. */
export const APP_LANGUAGES: AppLanguageDef[] = [
  { id: "system", androidEnum: "SYSTEM", label: "System Default (Auto)", isRtl: false },
  { id: "ar", androidEnum: "ARABIC", label: "العربية", isRtl: true },
  { id: "en", androidEnum: "ENGLISH", label: "English", isRtl: false },
  { id: "fr", androidEnum: "FRENCH", label: "Français", isRtl: false },
  { id: "es", androidEnum: "SPANISH", label: "Español", isRtl: false },
  { id: "de", androidEnum: "GERMAN", label: "Deutsch", isRtl: false },
  { id: "tr", androidEnum: "TURKISH", label: "Türkçe", isRtl: false },
  { id: "ru", androidEnum: "RUSSIAN", label: "Русский", isRtl: false },
  { id: "pt", androidEnum: "PORTUGUESE", label: "Português", isRtl: false },
];

const CONCRETE_LANGS: EffectiveLang[] = ["ar", "en", "fr", "es", "de", "tr", "ru", "pt"];

export function normalizeLangCode(raw: string | null | undefined): Lang {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "system" || s === "auto") return "system";
  if (s === "ar" || s === "arabic") return "ar";
  if (s === "en" || s === "english") return "en";
  if (s === "fr" || s === "french") return "fr";
  if (s === "es" || s === "spanish") return "es";
  if (s === "de" || s === "german") return "de";
  if (s === "tr" || s === "turkish") return "tr";
  if (s === "ru" || s === "russian") return "ru";
  if (s === "pt" || s === "portuguese") return "pt";
  return "system";
}

/** Exact port of Android `AppLanguage.resolveEffective()`. System falls back to English. */
export function resolveEffectiveLang(
  lang: string | null | undefined,
  systemLocale?: string
): EffectiveLang {
  const normalized = normalizeLangCode(lang);
  if (normalized !== "system") return normalized;
  const rawLocale =
    systemLocale ??
    (typeof navigator !== "undefined" ? navigator.language : undefined) ??
    "en";
  const primary = rawLocale.trim().toLowerCase().split(/[-_]/)[0];
  return (CONCRETE_LANGS as string[]).includes(primary) ? (primary as EffectiveLang) : "en";
}

/** Only Arabic is RTL. */
export function isRtlLang(lang: string | null | undefined, systemLocale?: string): boolean {
  return resolveEffectiveLang(lang, systemLocale) === "ar";
}

export interface QuernStrings {
  brand: string;
  navHome: string;
  navSearch: string;
  navLibrary: string;
  navSettings: string;
  whosWatching: string;
  createProfile: string;
  profileName: string;
  createBtn: string;
  cancelBtn: string;
  closeBtn: string;
  doneBtn: string;
  deleteBtn: string;
  backBtn: string;
  refreshBtn: string;
  manageProfiles: string;
  pictureLabel: string;
  backgroundLabel: string;
  choosePicture: string;
  chooseBackground: string;
  tabAll: string;
  tabAnimals: string;
  tabCharacters: string;
  tabPeople: string;
  tabMonogram: string;
  monogramHint: string;
  customAvatarTitle: string;
  customBgTitle: string;
  customUrlPrivacy: string;
  customUrlApply: string;
  customUrlClear: string;
  customUrlInvalid: string;
  emptyHomeTitle: string;
  emptyHomeDesc: string;
  signInAccountBtn: string;
  addAddonBtn: string;
  continueWatching: string;
  viewDetailsBtn: string;
  playBtn: string;
  resumeBtn: string;
  loadingCatalogs: string;
  searchTitle: string;
  searchPlaceholder: string;
  searchBtn: string;
  searchEmpty: string;
  searchNeedAddons: string;
  libraryTitle: string;
  favoritesTitle: string;
  libraryEmpty: string;
  addToFavorites: string;
  inFavorites: string;
  seasonsLabel: string;
  seasonPrefix: string;
  castLabel: string;
  sourcesTitle: string;
  loadingSources: string;
  noSourcesFound: string;
  openExternalBtn: string;
  switchSourceBtn: string;
  subtitlesBtn: string;
  subtitlesOff: string;
  subtitlesLocalBtn: string;
  subtitlesDelayLabel: string;
  subtitlesSizeLabel: string;
  subtitlesColorLabel: string;
  subtitlesBgLabel: string;
  subtitlesPosLabel: string;
  subtitlesBgBox: string;
  subtitlesBgShadow: string;
  subtitlesBgNone: string;
  audioTrackBtn: string;
  speedBtn: string;
  nextEpisodeBtn: string;
  playerErrorHint: string;
  settingsTitle: string;
  secAccount: string;
  secAddons: string;
  secPlayback: string;
  secSubtitles: string;
  secHomeLayout: string;
  secProfiles: string;
  secSystem: string;
  languageLabel: string;
  languageDesc: string;
  uiScaleLabel: string;
  uiScaleDesc: string;
  cardSizeLabel: string;
  cardCompact: string;
  cardStandard: string;
  cardLarge: string;
  showHeroLabel: string;
  showContinueLabel: string;
  showRatingsLabel: string;
  prefSubLangLabel: string;
  prefSubLangDesc: string;
  skipStepLabel: string;
  autoNextEpLabel: string;
  defaultSpeedLabel: string;
  preferredPlayerLabel: string;
  playerBuiltin: string;
  playerExternal: string;
  customPlayerPathLabel: string;
  customPlayerPathPlaceholder: string;
  manageCatalogsTitle: string;
  manageCatalogsDesc: string;
  clearHistoryBtn: string;
  accountTitle: string;
  accountDesc: string;
  emailLabel: string;
  passwordLabel: string;
  signInBtn: string;
  signingInBtn: string;
  syncNowBtn: string;
  syncingBtn: string;
  signOutBtn: string;
  signedInAs: string;
  addonsTitle: string;
  addonsDesc: string;
  addonUrlPlaceholder: string;
  installAddonBtn: string;
  installingBtn: string;
  refreshAddonsBtn: string;
  noAddonsInstalled: string;
  syncIsolationNote: string;
  aboutTitle: string;
  licensesBtn: string;
  bgNames: Record<string, string>;
  // v1.9 - v1.12 additions
  secProfile: string;
  secAppearance: string;
  secLayout: string;
  secIntegrations: string;
  secAdvanced: string;
  secAbout: string;
  settingsSearchPlaceholder: string;
  crystalThemesTitle: string;
  crystalThemesDesc: string;
  amoledLabel: string;
  amoledDesc: string;
  navStyleLabel: string;
  navLeft: string;
  navAutoHide: string;
  navTopBar: string;
  sidebarAutoHideLabel: string;
  cardXLarge: string;
  cardShapeLabel: string;
  shapePortrait: string;
  shapeLandscape: string;
  shapeSquare: string;
  cardCornerLabel: string;
  cornerSharp: string;
  cornerRounded: string;
  cornerExtraRounded: string;
  showLabelsLabel: string;
  cwSortLabel: string;
  cwSortRecent: string;
  cwSortProgress: string;
  cwSortTitle: string;
  cwActionLabel: string;
  cwActionDetails: string;
  cwActionResume: string;
  collectionsTitle: string;
  collectionsDesc: string;
  newCollectionPlaceholder: string;
  createCollectionBtn: string;
  pinnedLabel: string;
  pinBtn: string;
  unpinBtn: string;
  addFolderBtn: string;
  homeRowOrderTitle: string;
  homeRowOrderDesc: string;
  resetOrderBtn: string;
  pluginsTitle: string;
  pluginsDesc: string;
  pluginsMasterLabel: string;
  pluginRepoPlaceholder: string;
  addPluginRepoBtn: string;
  pluginBadge: string;
  mayNotPlayBadge: string;
  safeModeBannerText: string;
  restartNormallyBtn: string;
  sendReportBtn: string;
  diagnosticReportBtn: string;
  diagnosticReportTitle: string;
  copyReportBtn: string;
  copiedLabel: string;
  backupExportBtn: string;
  backupImportBtn: string;
  playbackInfoBtn: string;
  switchingSourceToast: string;
  enterFullscreen: string;
  exitFullscreen: string;
  signOutConfirmTitle: string;
  signOutConfirmBody: string;
  signOutSaveFailedBody: string;
  signOutAnywayBtn: string;
  deleteAccountBtn: string;
  deleteAccountStep1Title: string;
  deleteAccountStep1Body: string;
  deleteAccountStep2Title: string;
  deleteAccountStep2Body: string;
  deleteAccountContinueBtn: string;
  deleteAccountConfirmBtn: string;
  pinLockedLabel: string;
  pinEnterSubtitle: string;
  pinWrongError: string;
  pinLockedOutPrefix: string;
  pinSetBtn: string;
  pinChangeBtn: string;
  pinRemoveBtn: string;
  pinCurrentSubtitle: string;
  pinNewSubtitle: string;
  pinConfirmSubtitle: string;
  pinMismatchError: string;
  pinSectionTitle: string;
  pinEnabledDesc: string;
  pinDisabledDesc: string;
  editProfileTitle: string;
  editProfilesBtn: string;
  doneEditingBtn: string;
  ringColorLabel: string;
  saveChangesBtn: string;
  deleteProfileBtn: string;
  deleteProfileConfirmTitle: string;
  deleteProfileConfirmBody: string;
  debridSectionTitle: string;
  debridConnected: string;
  debridNotConnected: string;
  debridInvalidKey: string;
  debridKeyPlaceholder: string;
  debridSaveBtn: string;
  debridRemoveBtn: string;
  debridDaysRemaining: string;
  debridExpired: string;
  debridLocalOnlyNote: string;
  debridCloudTitle: string;
  debridCloudQueue: string;
  debridCloudReady: string;
  debridCloudEmpty: string;
  debridCloudLoading: string;
  debridResolvingStream: string;
  debridResolveFailed: string;
  mediaServersTab: string;
  mediaServersTitle: string;
  mediaServersDesc: string;
  mediaServerAddBtn: string;
  mediaServerEditBtn: string;
  mediaServerTestSaveBtn: string;
  mediaServerTesting: string;
  mediaServerNameLabel: string;
  mediaServerTypeLabel: string;
  mediaServerUrlLabel: string;
  mediaServerUserLabel: string;
  mediaServerPasswordLabel: string;
  mediaServerTokenLabel: string;
  mediaServerKeepSecretHint: string;
  mediaServerEmpty: string;
  mediaServerDeleteConfirm: string;
  mediaServerBrowseFiles: string;
  mediaServerLocalOnlyNote: string;
  mediaServerExternalDisabled: string;
  webdavUpFolder: string;
  webdavEmptyFolder: string;
  cwRemoveBtn: string;
  cwMarkWatchedBtn: string;
  cwNextUpBadge: string;
  heroMinLeft: string;
  collectionAddTmdbDiscover: string;
  collectionAddTmdbList: string;
  collectionFolderEmpty: string;
  collectionSearchPlaceholder: string;
  collectionListIdPlaceholder: string;
  // Part A (Step 10)
  moreLikeThisTitle: string;
  trailersTitle: string;
  watchTrailerBtn: string;
  markWatchedBtn: string;
  markUnwatchedBtn: string;
  markSeasonWatchedBtn: string;
  markSeasonUnwatchedBtn: string;
  watchedBadgeLabel: string;
  moreOptionsBtn: string;
  castTitlesEmpty: string;
  retryBtn: string;
  episodesLoadFailed: string;
  // Part B (Step 11)
  spoilerShieldLabel: string;
  spoilerShieldDesc: string;
  spoilerHiddenLabel: string;
  previouslyOnTitle: string;
  seasonCompleteTitle: string;
  seasonCompleteDesc: string;
  seasonCompleteBack: string;
  seasonCompleteReplay: string;
  // Part C (Step 12)
  workedBeforeBadge: string;
  preferredAddonBadge: string;
  sessionExpiredTitle: string;
  sessionExpiredDesc: string;
  signInAgainBtn: string;
  // Batch 3 (Steps 13, 14, Episodes panel, Seek previews)
  skipIntroBtn: string;
  skipRecapBtn: string;
  skipCreditsBtn: string;
  segmentRecapLabel: string;
  segmentIntroLabel: string;
  segmentCreditsLabel: string;
  segmentMainLabel: string;
  skipIntroSettingLabel: string;
  skipIntroSettingDesc: string;
  introDbLookupLabel: string;
  introDbLookupDesc: string;
  skipOutroSettingLabel: string;
  skipOutroSettingDesc: string;
  introDbOdblCredit: string;
  nextEpisodeTitle: string;
  playNowBtn: string;
  startingInSec: string;
  stillWatchingTitle: string;
  stillWatchingBody: string;
  keepWatchingBtn: string;
  stopPlaybackBtn: string;
  stillWatchingSettingLabel: string;
  stillWatchingCountLabel: string;
  episodesCountSuffix: string;
  pressEscAgainToExit: string;
  playerEpisodesBtn: string;
  seekPreviewsLabel: string;
  seekPreviewsDesc: string;
  nextEpisodeStreamMissing: string;
  // Batch 4 (Search, Discover, New-episode badges)
  searchConnectionError: string;
  navDiscover: string;
  discoverTitle: string;
  discoverMovies: string;
  discoverSeries: string;
  discoverAnime: string;
  discoverAddonAll: string;
  discoverGenreAll: string;
  discoverLanguageAll: string;
  discoverYearAll: string;
  discoverBefore1980: string;
  discoverNoAddonsTitle: string;
  discoverNoAddonsBody: string;
  discoverOpenAddonsBtn: string;
  discoverChooseLanguageTitle: string;
  discoverChooseLanguageBody: string;
  discoverLoadMoreBtn: string;
  discoverRetryFailedBtn: string;
  discoverEmptyText: string;
  newEpisodeBadge: string;
  newEpisodesTodayTitle: string;
  // Batch 5: Key-change recovery, Full backup v1, QUERN1 & Stremio import
  keyMismatchTitle: string;
  keyMismatchNewerDesc: string;
  keyMismatchStartFreshDesc: string;
  startFreshBtn: string;
  startFreshWarning: string;
  startFreshConfirmBtn: string;
  fullBackupTitle: string;
  fullBackupDesc: string;
  fullBackupIncludeKeys: string;
  fullBackupPassword: string;
  fullBackupPasswordRepeat: string;
  fullBackupLinkWarning: string;
  fullBackupExportBtn: string;
  fullBackupImportBtn: string;
  fullBackupUnlockBtn: string;
  fullBackupUnlockedMsg: string;
  fullBackupMergeBtn: string;
  fullBackupReplaceBtn: string;
  fullBackupReplaceWarning: string;
  fullBackupReplacePlaceholder: string;
  fullBackupSkippedLabel: string;
  fullBackupSavedMsg: string;
  fullBackupHasKeysLegacy: string;
  fullBackupWithoutKeys: string;
  fullBackupWrongPassword: string;
  quern1Title: string;
  quern1Desc: string;
  quern1ExportBtn: string;
  quern1ImportBtn: string;
  quern1Placeholder: string;
  quern1CopiedMsg: string;
  stremioImportTitle: string;
  stremioImportDesc: string;
  stremioEmailLabel: string;
  stremioPasswordLabel: string;
  stremioAuthKeyLabel: string;
  stremioImportBtn: string;
  appIconTitle: string;
  appIconDesc: string;
  appIconExeNote: string;
  aboutTagline: string;
  aboutTechDetailsLabel: string;
  updateCardTitle: string;
  updateCurrentVersionLabel: string;
  updateLatestVersionLabel: string;
  updateChannelLabel: string;
  updateChannelStable: string;
  updateChannelBeta: string;
  updateCheckNowBtn: string;
  updateCheckingLabel: string;
  updateAvailableTitle: string;
  updateUpToDate: string;
  updateFoundStatus: string;
  updateErrorRateLimit: string;
  updateErrorNetwork: string;
  updateBtn: string;
  updateDownloadReadyBtn: string;
  updateWhatsNewBtn: string;
  updateLaterBtn: string;
  updateCancelBtn: string;
  updateCloseBtn: string;
  updateRetryBtn: string;
  updateInstallNowBtn: string;
  updateDownloadingLabel: string;
  updateBannerTitle: string;
  updateBannerSubtitle: string;
  updateWhatsNewTitle: string;
  updateWhatsNewAfterLabel: string;
  updateWhatsNewAfterDesc: string;
  updateWhatsNewEmpty: string;
  updateGotItBtn: string;
  updatePrereleaseBadge: string;
  updateInstallConfirmTitle: string;
  updateInstallConfirmBody: string;
  updateSmartScreenNote: string;
  updateErrorDownloadFailed: string;
  updateErrorSizeMismatch: string;
  updateErrorDigestMismatch: string;
  updateErrorInvalidHost: string;
  updateErrorInstallerUnavailable: string;
  smtcToggleLabel: string;
  smtcToggleDesc: string;
  prefAudioLangLabel: string;
  prefAudioLangDesc: string;
  audioLangOriginal: string;
  shortcutsTitle: string;
  shortcutsGroupPlayer: string;
  shortcutsGroupNavigation: string;
  shortcutsGroupApp: string;
  shortcutPlayPause: string;
  shortcutSeekBack: string;
  shortcutSeekForward: string;
  shortcutVolumeUp: string;
  shortcutVolumeDown: string;
  shortcutMute: string;
  shortcutFullscreen: string;
  shortcutSubtitles: string;
  shortcutAudio: string;
  shortcutNextEpisode: string;
  shortcutSpeedDown: string;
  shortcutSpeedUp: string;
  shortcutPlaybackInfo: string;
  shortcutBackExit: string;
  shortcutFocusSearch: string;
  shortcutExitOrClose: string;
  shortcutOpenHelp: string;
  traySectionTitle: string;
  closeToTrayLabel: string;
  closeToTrayDesc: string;
  keepPlayingInTrayLabel: string;
  keepPlayingInTrayDesc: string;
  startWithWindowsLabel: string;
  startWithWindowsDesc: string;
  startWithWindowsSafeMode: string;
  quitQuernBtn: string;
  trayOpenLabel: string;
  trayPauseLabel: string;
  trayResumeLabel: string;
  trayPauseResumeLabel: string;
  trayQuitLabel: string;
  trayFirstHideNotice: string;
  linksSectionTitle: string;
  linksQuernRegisteredDesc: string;
  stremioHandlerLabel: string;
  stremioHandlerDesc: string;
  stremioReplaceTitle: string;
  stremioReplaceBody: string;
  stremioReplaceConfirmBtn: string;
  deepLinkNoticeTitle: string;
  deepLinkUnsupportedMsg: string;
  deepLinkRejectedMsg: string;
  deepLinkAddonTitle: string;
  deepLinkConfirmFetchBody: string;
  deepLinkConfirmInstallBody: string;
  deepLinkHostLabel: string;
  deepLinkUrlLabel: string;
  deepLinkPreviewBtn: string;
  deepLinkInstallBtn: string;
}

const RAW_STRINGS: { en: QuernStrings; ar: QuernStrings } = {
  en: {
    brand: "QUERN",
    navHome: "Home",
    navSearch: "Search",
    navLibrary: "Library",
    navSettings: "Settings",
    whosWatching: "Who's watching?",
    createProfile: "Create Profile",
    profileName: "Profile Name",
    createBtn: "Create",
    cancelBtn: "Cancel",
    closeBtn: "Close",
    doneBtn: "Done",
    deleteBtn: "Delete",
    backBtn: "Back",
    refreshBtn: "Refresh",
    manageProfiles: "Manage Profiles",
    pictureLabel: "Picture",
    backgroundLabel: "Background",
    choosePicture: "Choose a picture",
    chooseBackground: "Choose a background",
    tabAll: "All",
    tabAnimals: "Animals",
    tabCharacters: "Characters",
    tabPeople: "People",
    tabMonogram: "Monogram",
    monogramHint: "Serif initials on tinted obsidian glass",
    customAvatarTitle: "Custom picture URL (HTTPS)",
    customBgTitle: "Custom image URL (HTTPS)",
    customUrlPrivacy: "Privacy note: the image host can see your device's IP address.",
    customUrlApply: "Use link",
    customUrlClear: "Clear link",
    customUrlInvalid: "Link must start with https:// and include a valid host",
    emptyHomeTitle: "Sign in or Add an Addon to Get Started",
    emptyHomeDesc:
      "Quern is a client-only player with no bundled sources or catalogs. Sign in to your Quern account to sync your addons, profiles & Continue Watching from TV, or add any Stremio addon URL directly.",
    signInAccountBtn: "Sign in to Quern Account",
    addAddonBtn: "Add Addon URL",
    continueWatching: "Continue Watching",
    viewDetailsBtn: "Details & Sources",
    playBtn: "Play",
    resumeBtn: "Resume",
    loadingCatalogs: "Loading your catalogs…",
    searchTitle: "Search Everywhere",
    searchPlaceholder: "Search movies & series across your addons…",
    searchBtn: "Search",
    searchEmpty: "No results found. Try another title.",
    searchNeedAddons: "Install an addon or sign in to your Quern account first to search.",
    libraryTitle: "Library",
    favoritesTitle: "Favorites",
    libraryEmpty: "No favorites or watch history yet for this profile.",
    addToFavorites: "Add to Library",
    inFavorites: "In Library",
    seasonsLabel: "Seasons & Episodes",
    seasonPrefix: "Season",
    castLabel: "Cast",
    sourcesTitle: "Available Sources",
    loadingSources: "Finding streams across your addons…",
    noSourcesFound: "No playable streams returned by your enabled addons for this title.",
    openExternalBtn: "Open External",
    switchSourceBtn: "Sources",
    subtitlesBtn: "Subtitles",
    subtitlesOff: "Off",
    subtitlesLocalBtn: "Load .SRT / .VTT from PC",
    subtitlesDelayLabel: "Subtitle Sync (Delay)",
    subtitlesSizeLabel: "Text Size",
    subtitlesColorLabel: "Text Color",
    subtitlesBgLabel: "Background",
    subtitlesPosLabel: "Bottom Offset",
    subtitlesBgBox: "Glass Box",
    subtitlesBgShadow: "Drop Shadow",
    subtitlesBgNone: "None",
    audioTrackBtn: "Audio",
    speedBtn: "Speed",
    nextEpisodeBtn: "Next Episode",
    playerErrorHint:
      "This stream codec (e.g. MKV / HEVC / Dolby) isn't supported in WebView2. Click Open External to play it with mpv or VLC.",
    settingsTitle: "Settings",
    secAccount: "Account & Sync",
    secAddons: "Addons & Catalogs",
    secPlayback: "Playback",
    secSubtitles: "Subtitles",
    secHomeLayout: "Home & Appearance",
    secProfiles: "Profiles",
    secSystem: "System",
    languageLabel: "Language",
    languageDesc: "Switch between English (LTR) and Arabic (RTL)",
    uiScaleLabel: "Interface Size",
    uiScaleDesc: "Scale UI density for 1080p, 1440p, or 4K displays",
    cardSizeLabel: "Poster Card Size",
    cardCompact: "Compact",
    cardStandard: "Standard",
    cardLarge: "Large",
    showHeroLabel: "Show Hero Banner on Home",
    showContinueLabel: "Show Continue Watching Row",
    showRatingsLabel: "Show Rating Badges on Posters",
    prefSubLangLabel: "Preferred Subtitle Language",
    prefSubLangDesc: "Automatically picks matching subtitles when starting playback",
    skipStepLabel: "Skip Forward / Back Step",
    autoNextEpLabel: "Auto-play Next Episode",
    defaultSpeedLabel: "Default Playback Speed",
    preferredPlayerLabel: "Default Player",
    playerBuiltin: "Built-in Cinema Player",
    playerExternal: "External Player (mpv / VLC)",
    customPlayerPathLabel: "Custom External Player Path (optional)",
    customPlayerPathPlaceholder: "C:\\Program Files\\mpv\\mpv.exe",
    manageCatalogsTitle: "Visible Home Catalogs",
    manageCatalogsDesc: "Hide or show individual catalog rows from your installed addons",
    clearHistoryBtn: "Clear Watch History (This Profile)",
    accountTitle: "Quern Account & Cloud Sync",
    accountDesc:
      "Sign in with your Quern email and password to pull your encrypted addons, profiles, favorites, and Continue Watching. Your Android TV settings (settings_tv) are never touched.",
    emailLabel: "Email",
    passwordLabel: "Password",
    signInBtn: "Sign In & Sync",
    signingInBtn: "Signing in…",
    syncNowBtn: "Sync Now",
    syncingBtn: "Syncing…",
    signOutBtn: "Sign Out",
    signedInAs: "Signed in as",
    addonsTitle: "Installed Stremio Addons",
    addonsDesc: "Paste any Stremio addon manifest URL (https://…/manifest.json or stremio://…).",
    addonUrlPlaceholder: "https://example.com/manifest.json",
    installAddonBtn: "Install Addon",
    installingBtn: "Installing…",
    refreshAddonsBtn: "Refresh All",
    noAddonsInstalled: "No addons installed yet. Sign in to sync your TV addons or paste an addon URL above.",
    syncIsolationNote: "Isolated desktop settings (settings_desktop) — TV settings are never modified.",
    aboutTitle: "About Quern Windows",
    licensesBtn: "Open-Source Licenses",
    bgNames: {
      crystal_ruby: "Crystal Ruby",
      crystal_amethyst: "Crystal Amethyst",
      crystal_aurora: "Crystal Aurora",
      crystal_amber: "Crystal Sunset",
      crystal_emerald: "Crystal Emerald",
      crystal_rosegold: "Crystal Rose Gold",
      midnight: "Midnight",
      ember: "Ember",
      aurora: "Aurora",
      orchid: "Orchid",
      tide: "Tide",
      dune: "Dune",
      nebula: "Nebula",
      monsoon: "Monsoon",
      obsidian: "Obsidian",
    },
    secProfile: "Profile",
    secAppearance: "Appearance",
    secLayout: "Layout",
    secIntegrations: "Integrations",
    secAdvanced: "Advanced",
    secAbout: "About",
    settingsSearchPlaceholder: "Search settings…",
    crystalThemesTitle: "Crystal Themes",
    crystalThemesDesc: "Choose one of the 6 crystal palettes with matching background and Q logo.",
    amoledLabel: "AMOLED Pure Black",
    amoledDesc: "True #000000 background and surfaces while keeping your theme accent.",
    navStyleLabel: "Navigation Style",
    navLeft: "Left Sidebar",
    navAutoHide: "Auto-Hide Sidebar",
    navTopBar: "Top Bar",
    sidebarAutoHideLabel: "Collapse Sidebar Until Hover",
    cardXLarge: "Extra Large",
    cardShapeLabel: "Card Shape",
    shapePortrait: "Portrait (2:3)",
    shapeLandscape: "Landscape (16:9)",
    shapeSquare: "Square (1:1)",
    cardCornerLabel: "Card Corners",
    cornerSharp: "Sharp",
    cornerRounded: "Rounded",
    cornerExtraRounded: "Extra Rounded",
    showLabelsLabel: "Show Title Labels Under Posters",
    cwSortLabel: "Continue Watching Sort",
    cwSortRecent: "Recently Watched",
    cwSortProgress: "Most Progress",
    cwSortTitle: "Title (A–Z)",
    cwActionLabel: "Continue Watching Click Action",
    cwActionDetails: "Open Details",
    cwActionResume: "Resume Directly",
    collectionsTitle: "Collections",
    collectionsDesc: "Build custom folders from your catalogs and pin them as Home rows.",
    newCollectionPlaceholder: "Collection name (e.g. Sci-Fi Favorites)",
    createCollectionBtn: "Create Collection",
    pinnedLabel: "Pinned on Home",
    pinBtn: "Pin to Home",
    unpinBtn: "Unpin",
    addFolderBtn: "Add Catalog Folder",
    homeRowOrderTitle: "Home Row Order",
    homeRowOrderDesc: "Reorder catalog rows and pinned collections on Home.",
    resetOrderBtn: "Reset Default Order",
    pluginsTitle: "Plugins (Sandboxed)",
    pluginsDesc: "Add HTTPS plugin repositories. Plugins run in an isolated sandbox limited to their declared hosts.",
    pluginsMasterLabel: "Enable Plugins",
    pluginRepoPlaceholder: "https://example.com/plugins.json",
    addPluginRepoBtn: "Add Repository",
    pluginBadge: "Plugin",
    mayNotPlayBadge: "May not play",
    safeModeBannerText: "Quern restarted in Safe Mode after a problem.",
    restartNormallyBtn: "Restart normally",
    sendReportBtn: "Send report",
    diagnosticReportBtn: "Diagnostic Report",
    diagnosticReportTitle: "Sanitized Diagnostic Report",
    copyReportBtn: "Copy Report",
    copiedLabel: "Copied!",
    backupExportBtn: "Export JSON Backup",
    backupImportBtn: "Import JSON Backup",
    playbackInfoBtn: "Info",
    switchingSourceToast: "Switching to next source…",
    enterFullscreen: "Full screen",
    exitFullscreen: "Exit full screen",
    signOutConfirmTitle: "Sign out of Quern?",
    signOutConfirmBody:
      "Pending changes will be synced first, then local account data on this PC will be cleared.",
    signOutSaveFailedBody:
      "Could not save pending changes to the server (offline or sync conflict). You can cancel or sign out anyway and lose unsynced edits on this PC.",
    signOutAnywayBtn: "Sign out anyway",
    deleteAccountBtn: "Delete Account",
    deleteAccountStep1Title: "Delete your Quern account?",
    deleteAccountStep1Body:
      "This permanently removes your account and all synced data (addons, profiles, collections, favorites, progress and plugins) from the server.",
    deleteAccountStep2Title: "Final confirmation",
    deleteAccountStep2Body:
      "This action cannot be undone. Are you sure you want to permanently delete your Quern account and clear local data?",
    deleteAccountContinueBtn: "Continue",
    deleteAccountConfirmBtn: "Delete Permanently",
    pinLockedLabel: "PIN Locked",
    pinEnterSubtitle: "Enter 4-digit PIN to unlock this profile",
    pinWrongError: "Incorrect PIN. Try again.",
    pinLockedOutPrefix: "Too many wrong attempts. Try again in",
    pinSetBtn: "Set PIN",
    pinChangeBtn: "Change PIN",
    pinRemoveBtn: "Remove PIN",
    pinCurrentSubtitle: "Enter current 4-digit PIN",
    pinNewSubtitle: "Choose a new 4-digit PIN",
    pinConfirmSubtitle: "Re-enter new 4-digit PIN to confirm",
    pinMismatchError: "PINs do not match. Try again.",
    pinSectionTitle: "Profile PIN",
    pinEnabledDesc: "PIN required on every app launch and when switching to this profile.",
    pinDisabledDesc: "No PIN set. Anyone on this PC can open this profile.",
    editProfileTitle: "Edit Profile",
    editProfilesBtn: "Edit Profiles",
    doneEditingBtn: "Done Editing",
    ringColorLabel: "Avatar Ring Color",
    saveChangesBtn: "Save Changes",
    deleteProfileBtn: "Delete Profile",
    deleteProfileConfirmTitle: "Delete this profile?",
    deleteProfileConfirmBody: "This removes the profile from your account. Watch history and favorites for it will no longer appear.",
    debridSectionTitle: "Debrid Services",
    debridConnected: "Connected",
    debridNotConnected: "Not connected",
    debridInvalidKey: "Invalid key",
    debridKeyPlaceholder: "Enter API key",
    debridSaveBtn: "Save",
    debridRemoveBtn: "Remove",
    debridDaysRemaining: "days remaining",
    debridExpired: "Expired",
    debridLocalOnlyNote: "Saved on this PC. Add a Debrid key once from the TV or phone to sync it.",
    debridCloudTitle: "Debrid Cloud",
    debridCloudQueue: "Queue (Downloading / Uncached)",
    debridCloudReady: "Ready to Play",
    debridCloudEmpty: "No cloud items found across your connected Debrid services.",
    debridCloudLoading: "Loading Debrid cloud library…",
    debridResolvingStream: "Resolving stream via Debrid…",
    debridResolveFailed: "Could not resolve this torrent stream through your connected Debrid services.",
    mediaServersTab: "Media Servers",
    mediaServersTitle: "Personal Media Servers",
    mediaServersDesc: "Connect your own Jellyfin, Emby, Plex, or WebDAV server. Credentials stay encrypted on this PC and never leave Quern.",
    mediaServerAddBtn: "Add Server",
    mediaServerEditBtn: "Edit",
    mediaServerTestSaveBtn: "Test & Save",
    mediaServerTesting: "Testing connection…",
    mediaServerNameLabel: "Display Name",
    mediaServerTypeLabel: "Server Type",
    mediaServerUrlLabel: "Server URL",
    mediaServerUserLabel: "Username",
    mediaServerPasswordLabel: "Password",
    mediaServerTokenLabel: "Access Token / Key",
    mediaServerKeepSecretHint: "Leave blank to keep existing saved credential.",
    mediaServerEmpty: "No personal media servers configured yet.",
    mediaServerDeleteConfirm: "Remove this media server from Quern?",
    mediaServerBrowseFiles: "Browse Files",
    mediaServerLocalOnlyNote: "Saved on this PC. Add a server or key once from the TV or phone to sync it.",
    mediaServerExternalDisabled: "External player is disabled for personal media server streams so credentials stay inside Quern.",
    webdavUpFolder: "Up one level",
    webdavEmptyFolder: "This folder has no subfolders or video files.",
    cwRemoveBtn: "Remove from Continue Watching",
    cwMarkWatchedBtn: "Mark as watched",
    cwNextUpBadge: "Next up",
    heroMinLeft: "min left",
    collectionAddTmdbDiscover: "Add TMDB Discover Folder",
    collectionAddTmdbList: "Add TMDB List Folder",
    collectionFolderEmpty: "No titles found in this folder.",
    collectionSearchPlaceholder: "Search genre, studio, network or keyword…",
    collectionListIdPlaceholder: "TMDB List ID (number)",
    moreLikeThisTitle: "More like this",
    trailersTitle: "Trailers",
    watchTrailerBtn: "Trailer",
    markWatchedBtn: "Mark as watched",
    markUnwatchedBtn: "Mark as unwatched",
    markSeasonWatchedBtn: "Mark season as watched",
    markSeasonUnwatchedBtn: "Mark season as unwatched",
    watchedBadgeLabel: "Watched",
    moreOptionsBtn: "More options",
    castTitlesEmpty: "No titles found for this cast member.",
    retryBtn: "Retry",
    episodesLoadFailed: "No episodes loaded.",
    spoilerShieldLabel: "Hide episode spoilers",
    spoilerShieldDesc: "Masks thumbnails and titles of unwatched episodes until you watch them.",
    spoilerHiddenLabel: "Spoiler hidden",
    previouslyOnTitle: "Previously on",
    seasonCompleteTitle: "Season Complete",
    seasonCompleteDesc: "You finished the last available episode.",
    seasonCompleteBack: "Back to Details",
    seasonCompleteReplay: "Replay Episode",
    workedBeforeBadge: "Worked before",
    preferredAddonBadge: "Preferred source",
    sessionExpiredTitle: "Session expired — enter your password",
    sessionExpiredDesc: "Your local data and unsynced changes are safe. Enter your password to resume syncing.",
    signInAgainBtn: "Sign in again",
    skipIntroBtn: "Skip Intro",
    skipRecapBtn: "Skip Recap",
    skipCreditsBtn: "Skip Credits",
    segmentRecapLabel: "Recap",
    segmentIntroLabel: "Intro",
    segmentCreditsLabel: "Credits",
    segmentMainLabel: "Main",
    skipIntroSettingLabel: "Skip Intro",
    skipIntroSettingDesc: "Shows Skip Intro from chapters, online timings or your own intro mark.",
    introDbLookupLabel: "Online intro timings (IntroDB)",
    introDbLookupDesc: "Sends the title's IMDb ID and episode number to introdb.app to find intro and credits times.",
    skipOutroSettingLabel: "Next episode button",
    skipOutroSettingDesc: "Shows the next episode button near the end, using credits markers when available.",
    introDbOdblCredit: "Skip timings: IntroDB (introdb.app), ODbL",
    nextEpisodeTitle: "Next Episode",
    playNowBtn: "Play Now",
    startingInSec: "Starting in {s}s",
    stillWatchingTitle: "Still watching?",
    stillWatchingBody: "Playback will stop in {s} s if there is no response.",
    keepWatchingBtn: "Keep watching",
    stopPlaybackBtn: "Stop",
    stillWatchingSettingLabel: "Ask if I'm still watching",
    stillWatchingCountLabel: "Ask after episodes in a row",
    episodesCountSuffix: "{n} episodes",
    pressEscAgainToExit: "Press Esc again to exit",
    playerEpisodesBtn: "Episodes",
    seekPreviewsLabel: "Seek preview thumbnails",
    seekPreviewsDesc: "Show preview thumbnails while scrubbing the timeline.",
    nextEpisodeStreamMissing: "No automatic stream found for {ep}.",
    searchConnectionError: "Couldn't reach any search source. Check your connection and try again.",
    navDiscover: "Discover",
    discoverTitle: "Discover",
    discoverMovies: "Movies",
    discoverSeries: "Series",
    discoverAnime: "Anime",
    discoverAddonAll: "All addons",
    discoverGenreAll: "All genres",
    discoverLanguageAll: "All languages",
    discoverYearAll: "All years",
    discoverBefore1980: "Before 1980",
    discoverNoAddonsTitle: "No Discover catalogs available",
    discoverNoAddonsBody: "Install or enable an addon with catalogs to browse Movies, Series, and Anime here.",
    discoverOpenAddonsBtn: "Open Addons",
    discoverChooseLanguageTitle: "Choose a language",
    discoverChooseLanguageBody: "Pick a language above to load titles for this filter.",
    discoverLoadMoreBtn: "Load more",
    discoverRetryFailedBtn: "Retry failed",
    discoverEmptyText: "No titles match these filters yet.",
    newEpisodeBadge: "New",
    newEpisodesTodayTitle: "New episodes",
    keyMismatchTitle: "Account encryption key changed",
    keyMismatchNewerDesc: "Some encrypted account data could not be read with your current password. Re-enter the password used on your other devices.",
    keyMismatchStartFreshDesc: "Older encrypted account data could not be read with your current password. Check other devices first before starting fresh.",
    startFreshBtn: "Start fresh with this device",
    startFreshWarning: "First check whether another TV or phone still has your data. The old addons, plugins, keys and watch progress in your account that cannot be read will be replaced with what is on this device, even if it is empty.",
    startFreshConfirmBtn: "Replace unreadable data",
    fullBackupTitle: "Full backup (quern-backup v1)",
    fullBackupDesc: "Export or restore your full Quern setup, compatible with Quern on Android TV and phone.",
    fullBackupIncludeKeys: "Include keys and passwords (encrypts entire file)",
    fullBackupPassword: "Backup password",
    fullBackupPasswordRepeat: "Repeat password",
    fullBackupLinkWarning: "Addon links can contain your personal service keys. Keep this file private, or add a password.",
    fullBackupExportBtn: "Export full backup",
    fullBackupImportBtn: "Open backup file",
    fullBackupUnlockBtn: "Unlock backup",
    fullBackupUnlockedMsg: "Backup unlocked. Keys are included.",
    fullBackupMergeBtn: "Merge (default)",
    fullBackupReplaceBtn: "Replace data on this device",
    fullBackupReplaceWarning: "All local data will be cleared first, including keys. Sign-in is kept. Type Replace to confirm.",
    fullBackupReplacePlaceholder: "Type Replace",
    fullBackupSkippedLabel: "Skipped sections",
    fullBackupSavedMsg: "Backup saved.",
    fullBackupHasKeysLegacy: "Legacy backup. A wrong password skips keys in Merge and cancels Replace.",
    fullBackupWithoutKeys: "No separate keys section. Addon links may still contain keys.",
    fullBackupWrongPassword: "Incorrect password or damaged file. Nothing changed.",
    quern1Title: "Portable Sync Code (QUERN1:)",
    quern1Desc: "Shares only enabled addon URLs and basic look/language settings. No Debrid keys, servers, profiles or history.",
    quern1ExportBtn: "Generate QUERN1 code",
    quern1ImportBtn: "Import QUERN1 code",
    quern1Placeholder: "Paste QUERN1:... code",
    quern1CopiedMsg: "QUERN1 code generated and copied.",
    stremioImportTitle: "Import from Stremio Account",
    stremioImportDesc: "Import your addons, library, and watch progress using your Stremio email & password or AuthKey. Credentials are not saved.",
    stremioEmailLabel: "Stremio email",
    stremioPasswordLabel: "Stremio password",
    stremioAuthKeyLabel: "Or Stremio AuthKey",
    stremioImportBtn: "Import from Stremio",
    appIconTitle: "App icon",
    appIconDesc: "Choose the icon shown in the taskbar and Alt+Tab. Independent of your theme.",
    appIconExeNote: "Changes take effect immediately while running. The shortcut and .exe icon change only with a new install.",
    aboutTagline: "Client-only native Windows media player",
    aboutTechDetailsLabel: "Technical details",
    updateCardTitle: "Updates",
    updateCurrentVersionLabel: "Current version",
    updateLatestVersionLabel: "Latest available",
    updateChannelLabel: "Update channel",
    updateChannelStable: "Stable",
    updateChannelBeta: "Beta (includes prereleases)",
    updateCheckNowBtn: "Check now",
    updateCheckingLabel: "Checking for updates…",
    updateAvailableTitle: "Update available: v{version}",
    updateUpToDate: "You're up to date.",
    updateFoundStatus: "Version v{version} is available.",
    updateErrorRateLimit: "GitHub API rate limit reached. Please try again later.",
    updateErrorNetwork: "Could not check for updates. Check your connection and try again.",
    updateBtn: "Update",
    updateDownloadReadyBtn: "Install update",
    updateWhatsNewBtn: "What's new",
    updateLaterBtn: "Later",
    updateCancelBtn: "Cancel",
    updateCloseBtn: "Close",
    updateRetryBtn: "Retry",
    updateInstallNowBtn: "Install now",
    updateDownloadingLabel: "Downloading… {pct}% ({size})",
    updateBannerTitle: "Quern Windows v{version} is available",
    updateBannerSubtitle: "View what's new or download the installer.",
    updateWhatsNewTitle: "What's new in v{version}",
    updateWhatsNewAfterLabel: "Show \"What's new\" after updating",
    updateWhatsNewAfterDesc: "Display release notes once the first time a new version starts.",
    updateWhatsNewEmpty: "No release notes were provided for this version.",
    updateGotItBtn: "Got it",
    updatePrereleaseBadge: "Prerelease",
    updateInstallConfirmTitle: "Install Quern Windows v{version}?",
    updateInstallConfirmBody: "The setup wizard will open and Quern will close so files can be replaced. Nothing installs silently.",
    updateSmartScreenNote: "Windows may show a SmartScreen warning because this installer is not code-signed. If prompted, choose More info, then Run anyway.",
    updateErrorDownloadFailed: "Download failed. Please try again.",
    updateErrorSizeMismatch: "Downloaded file size did not match the release. The file was deleted.",
    updateErrorDigestMismatch: "Downloaded file SHA-256 verification failed. The file was deleted.",
    updateErrorInvalidHost: "Download blocked: redirect left GitHub hosts.",
    updateErrorInstallerUnavailable: "The verified installer file is not available.",
    smtcToggleLabel: "Windows media controls",
    smtcToggleDesc: "Show now-playing info in Windows and control playback with media keys or headsets.",
    prefAudioLangLabel: "Preferred Audio Language",
    prefAudioLangDesc: "Used when a series has no saved audio choice. Original keeps the stream's default track.",
    audioLangOriginal: "Original Audio",
    shortcutsTitle: "Keyboard Shortcuts",
    shortcutsGroupPlayer: "Player",
    shortcutsGroupNavigation: "Navigation",
    shortcutsGroupApp: "App",
    shortcutPlayPause: "Play / Pause",
    shortcutSeekBack: "Seek backward",
    shortcutSeekForward: "Seek forward",
    shortcutVolumeUp: "Volume up",
    shortcutVolumeDown: "Volume down",
    shortcutMute: "Mute / Unmute",
    shortcutFullscreen: "Toggle full screen",
    shortcutSubtitles: "Subtitles menu",
    shortcutAudio: "Audio tracks menu",
    shortcutNextEpisode: "Next episode",
    shortcutSpeedDown: "Decrease speed",
    shortcutSpeedUp: "Increase speed",
    shortcutPlaybackInfo: "Playback info",
    shortcutBackExit: "Close layer / Exit player",
    shortcutFocusSearch: "Focus Search",
    shortcutExitOrClose: "Exit full screen / Close dialog",
    shortcutOpenHelp: "Show keyboard shortcuts",
    traySectionTitle: "System Tray & Startup",
    closeToTrayLabel: "Close button minimizes to the tray",
    closeToTrayDesc: "Keep Quern running in the Windows notification area instead of exiting.",
    keepPlayingInTrayLabel: "Keep playing when closed to tray",
    keepPlayingInTrayDesc: "Continue playback in the background when minimized to the tray.",
    startWithWindowsLabel: "Start with Windows",
    startWithWindowsDesc: "Launch Quern minimized to the tray when you sign in (per-user, no admin required).",
    startWithWindowsSafeMode: "Disabled while Safe Mode is active.",
    quitQuernBtn: "Quit Quern",
    trayOpenLabel: "Open Quern",
    trayPauseLabel: "Pause",
    trayResumeLabel: "Resume",
    trayPauseResumeLabel: "Pause / Resume",
    trayQuitLabel: "Quit",
    trayFirstHideNotice: "Quern is still running in the system tray.\nClick the tray icon to reopen, or right-click and choose Quit to exit.",
    linksSectionTitle: "Browser Links",
    linksQuernRegisteredDesc: "quern:// links open in Quern automatically (addon manifest links only, always confirmed before installing).",
    stremioHandlerLabel: "Open stremio:// links with Quern",
    stremioHandlerDesc: "Off by default so it never takes over from the Stremio app. Turning it off restores the previous handler.",
    stremioReplaceTitle: "Replace existing stremio:// handler?",
    stremioReplaceBody: "Another app is currently registered to open stremio:// links. Quern will remember it and restore it if you turn this toggle off.",
    stremioReplaceConfirmBtn: "Replace handler",
    deepLinkNoticeTitle: "Link not opened",
    deepLinkUnsupportedMsg: "This link type is not supported. Only addon manifest links can be opened in Quern.",
    deepLinkRejectedMsg: "This link was rejected because it is invalid, oversized, or does not point to a public HTTPS host.",
    deepLinkAddonTitle: "Open addon link?",
    deepLinkConfirmFetchBody: "Nothing has been fetched or installed yet. Verify the host and URL below before loading the addon manifest.",
    deepLinkConfirmInstallBody: "Review the addon details below. Nothing is installed until you press Install.",
    deepLinkHostLabel: "Host",
    deepLinkUrlLabel: "HTTPS Manifest URL",
    deepLinkPreviewBtn: "Load preview",
    deepLinkInstallBtn: "Install addon",
  },
  ar: {
    brand: "QUERN",
    navHome: "الرئيسية",
    navSearch: "البحث",
    navLibrary: "المكتبة",
    navSettings: "الإعدادات",
    whosWatching: "مين يشاهد؟",
    createProfile: "إنشاء بروفايل",
    profileName: "اسم البروفايل",
    createBtn: "إنشاء",
    cancelBtn: "إلغاء",
    closeBtn: "إغلاق",
    doneBtn: "تم",
    deleteBtn: "حذف",
    backBtn: "رجوع",
    refreshBtn: "تحديث",
    manageProfiles: "إدارة البروفايلات",
    pictureLabel: "الصورة",
    backgroundLabel: "الخلفية",
    choosePicture: "اختر صورة",
    chooseBackground: "اختر خلفية",
    tabAll: "الكل",
    tabAnimals: "حيوانات",
    tabCharacters: "شخصيات",
    tabPeople: "أشخاص",
    tabMonogram: "مونوغرام",
    monogramHint: "أحرف الاسم بخط سيريف على زجاج داكن ملوّن",
    customAvatarTitle: "رابط صورة مخصّصة (HTTPS)",
    customBgTitle: "رابط خلفية مخصّصة (HTTPS)",
    customUrlPrivacy: "ملاحظة خصوصية: يمكن لمستضيف الصورة رؤية عنوان IP الخاص بجهازك.",
    customUrlApply: "استخدام الرابط",
    customUrlClear: "مسح الرابط",
    customUrlInvalid: "يجب أن يبدأ الرابط بـ https:// ويحتوي على نطاق صالح",
    emptyHomeTitle: "سجّل الدخول أو أضف مصدراً للبدء",
    emptyHomeDesc:
      "Quern مشغّل عميل فقط ولا يحتوي على أي مصادر مدمجة. سجّل الدخول بحسابك في Quern لجلب إضافاتك وبروفايلاتك و«أكمل المشاهدة» من الشاشة تلقائياً، أو أضف رابط أي إضافة Stremio مباشرة.",
    signInAccountBtn: "تسجيل الدخول بحساب Quern",
    addAddonBtn: "إضافة مصدر (Addon URL)",
    continueWatching: "أكمل المشاهدة",
    viewDetailsBtn: "التفاصيل والمصادر",
    playBtn: "تشغيل",
    resumeBtn: "متابعة",
    loadingCatalogs: "جاري تحميل الكتالوجات…",
    searchTitle: "البحث الشامل",
    searchPlaceholder: "ابحث عن أفلام ومسلسلات عبر إضافاتك…",
    searchBtn: "بحث",
    searchEmpty: "لم يتم العثور على نتائج. جرّب اسماً آخر.",
    searchNeedAddons: "أضف إضافة أو سجّل الدخول بحسابك في Quern أولاً لتتمكن من البحث.",
    libraryTitle: "المكتبة",
    favoritesTitle: "المفضلة",
    libraryEmpty: "لا توجد مفضلة أو سجل مشاهدة لهذا البروفايل بعد.",
    addToFavorites: "إضافة للمكتبة",
    inFavorites: "في المكتبة",
    seasonsLabel: "المواسم والحلقات",
    seasonPrefix: "الموسم",
    castLabel: "طاقم التمثيل",
    sourcesTitle: "المصادر المتاحة",
    loadingSources: "جاري جلب الروابط من إضافاتك…",
    noSourcesFound: "لم تُرجع الإضافات المفعّلة أي مصادر تشغيل لهذا العمل.",
    openExternalBtn: "مشغّل خارجي",
    switchSourceBtn: "المصادر",
    subtitlesBtn: "الترجمة",
    subtitlesOff: "إيقاف",
    subtitlesLocalBtn: "تحميل ملف .SRT / .VTT من الجهاز",
    subtitlesDelayLabel: "مزامنة الترجمة (التأخير)",
    subtitlesSizeLabel: "حجم الخط",
    subtitlesColorLabel: "لون النص",
    subtitlesBgLabel: "خلفية الترجمة",
    subtitlesPosLabel: "ارتفاع الترجمة",
    subtitlesBgBox: "صندوق زجاجي",
    subtitlesBgShadow: "ظل ناعم",
    subtitlesBgNone: "بدون خلفية",
    audioTrackBtn: "الصوت",
    speedBtn: "السرعة",
    nextEpisodeBtn: "الحلقة التالية",
    playerErrorHint:
      "ترميز هذا البث (مثل MKV أو HEVC أو Dolby) غير مدعوم داخل WebView2. اضغط «مشغّل خارجي» لتشغيله عبر mpv أو VLC.",
    settingsTitle: "الإعدادات",
    secAccount: "الحساب والمزامنة",
    secAddons: "الإضافات والكتالوجات",
    secPlayback: "التشغيل والمشغّل",
    secSubtitles: "الترجمة",
    secHomeLayout: "المظهر والصفحة الرئيسية",
    secProfiles: "البروفايلات",
    secSystem: "النظام",
    languageLabel: "اللغة",
    languageDesc: "التبديل بين الإنجليزية والعربية (RTL)",
    uiScaleLabel: "حجم الواجهة",
    uiScaleDesc: "ضبط حجم الواجهة لشاشات 1080p أو 1440p أو 4K",
    cardSizeLabel: "حجم بطاقات البوستر",
    cardCompact: "صغير",
    cardStandard: "قياسي",
    cardLarge: "كبير",
    showHeroLabel: "إظهار البانر الرئيسي في الصفحة الرئيسية",
    showContinueLabel: "إظهار صف «أكمل المشاهدة»",
    showRatingsLabel: "إظهار التقييم على البوسترات",
    prefSubLangLabel: "لغة الترجمة المفضّلة",
    prefSubLangDesc: "تُختار الترجمة المطابقة تلقائياً عند بدء التشغيل",
    skipStepLabel: "مقدار التقديم والترجيع",
    autoNextEpLabel: "تشغيل الحلقة التالية تلقائياً",
    defaultSpeedLabel: "سرعة التشغيل الافتراضية",
    preferredPlayerLabel: "المشغّل الافتراضي",
    playerBuiltin: "المشغّل المدمج (Cinema HUD)",
    playerExternal: "المشغّل الخارجي (mpv / VLC)",
    customPlayerPathLabel: "مسار مشغّل خارجي مخصّص (اختياري)",
    customPlayerPathPlaceholder: "C:\\Program Files\\mpv\\mpv.exe",
    manageCatalogsTitle: "الكتالوجات الظاهرة في الرئيسية",
    manageCatalogsDesc: "إخفاء أو إظهار صفوف كتالوجات محددة من إضافاتك المثبّتة",
    clearHistoryBtn: "مسح سجل المشاهدة (لهذا البروفايل)",
    accountTitle: "حساب Quern والمزامنة السحابية",
    accountDesc:
      "سجّل الدخول بإيميل وكلمة مرور حسابك في Quern لجلب إضافاتك المشفّرة وبروفايلاتك والمفضلة و«أكمل المشاهدة» فوراً — بدون أي تأثير على إعدادات الشاشة (settings_tv).",
    emailLabel: "البريد الإلكتروني",
    passwordLabel: "كلمة المرور",
    signInBtn: "تسجيل الدخول والمزامنة",
    signingInBtn: "جاري تسجيل الدخول…",
    syncNowBtn: "مزامنة الآن",
    syncingBtn: "جاري المزامنة…",
    signOutBtn: "تسجيل الخروج",
    signedInAs: "مسجّل الدخول باسم",
    addonsTitle: "إضافات Stremio المثبّتة",
    addonsDesc: "الصق رابط manifest لأي إضافة Stremio (مثل https://…/manifest.json أو stremio://…).",
    addonUrlPlaceholder: "https://example.com/manifest.json",
    installAddonBtn: "تثبيت الإضافة",
    installingBtn: "جاري التثبيت…",
    refreshAddonsBtn: "تحديث الكل",
    noAddonsInstalled: "لا توجد إضافات مثبّتة بعد. سجّل الدخول لمزامنة إضافات الشاشة أو الصق رابط إضافة بالأعلى.",
    syncIsolationNote: "إعدادات Windows معزولة تماماً (settings_desktop) ولا تعدّل إعدادات التلفزيون أبداً.",
    aboutTitle: "حول Quern Windows",
    licensesBtn: "التراخيص مفتوحة المصدر",
    bgNames: {
      crystal_ruby: "كريستال ياقوت أحمر",
      crystal_amethyst: "كريستال جمشت",
      crystal_aurora: "كريستال الشفق",
      crystal_amber: "كريستال الغروب",
      crystal_emerald: "كريستال زمرد",
      crystal_rosegold: "كريستال ذهبي وردي",
      midnight: "منتصف الليل",
      ember: "جمر",
      aurora: "الشفق",
      orchid: "أوركيد",
      tide: "الموج العميق",
      dune: "كثبان",
      nebula: "سديم",
      monsoon: "عاصفة مطر",
      obsidian: "أوبسيديان",
    },
    secProfile: "البروفايل",
    secAppearance: "المظهر",
    secLayout: "التخطيط",
    secIntegrations: "التكاملات",
    secAdvanced: "متقدّم",
    secAbout: "حول التطبيق",
    settingsSearchPlaceholder: "ابحث في الإعدادات…",
    crystalThemesTitle: "سمات الكريستال",
    crystalThemesDesc: "اختر إحدى سمات الكريستال الست مع الخلفية وشعار Q المتطابق.",
    amoledLabel: "أسود نقي AMOLED",
    amoledDesc: "خلفية وأسطح سوداء نقية #000000 مع الاحتفاظ بلون السمة.",
    navStyleLabel: "نمط التنقّل",
    navLeft: "شريط جانبي",
    navAutoHide: "شريط جانبي يُخفى تلقائياً",
    navTopBar: "شريط علوي",
    sidebarAutoHideLabel: "طيّ الشريط الجانبي حتى التمرير",
    cardXLarge: "كبير جداً",
    cardShapeLabel: "شكل البطاقات",
    shapePortrait: "عمودي (2:3)",
    shapeLandscape: "أفقي (16:9)",
    shapeSquare: "مربع (1:1)",
    cardCornerLabel: "زوايا البطاقات",
    cornerSharp: "حادة",
    cornerRounded: "دائرية",
    cornerExtraRounded: "دائرية ناعمة",
    showLabelsLabel: "إظهار عناوين الأعمال أسفل البوستر",
    cwSortLabel: "ترتيب «أكمل المشاهدة»",
    cwSortRecent: "الأحدث مشاهدة",
    cwSortProgress: "الأكثر تقدّماً",
    cwSortTitle: "الاسم (أ–ي)",
    cwActionLabel: "إجراء النقر في «أكمل المشاهدة»",
    cwActionDetails: "فتح التفاصيل",
    cwActionResume: "متابعة التشغيل مباشرة",
    collectionsTitle: "المجموعات",
    collectionsDesc: "أنشئ مجلدات مخصّصة من كتالوجاتك وثبّتها كصفوف في الرئيسية.",
    newCollectionPlaceholder: "اسم المجموعة (مثلاً: أفلام الخيال العلمي)",
    createCollectionBtn: "إنشاء مجموعة",
    pinnedLabel: "مثبّتة في الرئيسية",
    pinBtn: "تثبيت في الرئيسية",
    unpinBtn: "إلغاء التثبيت",
    addFolderBtn: "إضافة مجلد كتالوج",
    homeRowOrderTitle: "ترتيب صفوف الرئيسية",
    homeRowOrderDesc: "رتّب صفوف الكتالوجات والمجموعات المثبّتة في الصفحة الرئيسية.",
    resetOrderBtn: "إعادة الترتيب الافتراضي",
    pluginsTitle: "الإضافات البرمجية (Plugins)",
    pluginsDesc: "أضف مستودعات HTTPS. تعمل الإضافات داخل بيئة معزولة مقصورة على النطاقات المصرّح بها.",
    pluginsMasterLabel: "تفعيل الإضافات البرمجية",
    pluginRepoPlaceholder: "https://example.com/plugins.json",
    addPluginRepoBtn: "إضافة مستودع",
    pluginBadge: "Plugin",
    mayNotPlayBadge: "قد لا يعمل",
    safeModeBannerText: "أعاد Quern التشغيل في الوضع الآمن بعد حدوث مشكلة.",
    restartNormallyBtn: "إعادة التشغيل بشكل طبيعي",
    sendReportBtn: "إرسال تقرير",
    diagnosticReportBtn: "تقرير التشخيص",
    diagnosticReportTitle: "تقرير التشخيص المنقّح",
    copyReportBtn: "نسخ التقرير",
    copiedLabel: "تم النسخ!",
    backupExportBtn: "تصدير نسخة احتياطية JSON",
    backupImportBtn: "استيراد نسخة احتياطية JSON",
    playbackInfoBtn: "معلومات",
    switchingSourceToast: "جاري التبديل للمصدر التالي…",
    enterFullscreen: "ملء الشاشة",
    exitFullscreen: "إنهاء ملء الشاشة",
    signOutConfirmTitle: "تسجيل الخروج من Quern؟",
    signOutConfirmBody:
      "ستُزامَن التعديلات المعلّقة أولاً ثم تُمسح بيانات الحساب المحلية من هذا الجهاز.",
    signOutSaveFailedBody:
      "تعذّر حفظ التعديلات المعلّقة على الخادم (انقطاع الاتصال أو تعارض مزامنة). يمكنك الإلغاء أو تسجيل الخروج على أي حال وفقدان التعديلات غير المتزامنة.",
    signOutAnywayBtn: "تسجيل الخروج على أي حال",
    deleteAccountBtn: "حذف الحساب",
    deleteAccountStep1Title: "حذف حسابك في Quern؟",
    deleteAccountStep1Body:
      "سيؤدي هذا إلى حذف حسابك وجميع البيانات المتزامنة نهائياً من الخادم (الإضافات، البروفايلات، المجموعات، المفضلة، سجل المشاهدة والـ Plugins).",
    deleteAccountStep2Title: "تأكيد نهائي",
    deleteAccountStep2Body:
      "لا يمكن التراجع عن هذا الإجراء. هل أنت متأكد من حذف حسابك نهائياً ومسح البيانات المحلية؟",
    deleteAccountContinueBtn: "متابعة",
    deleteAccountConfirmBtn: "حذف نهائي",
    pinLockedLabel: "محمي برمز PIN",
    pinEnterSubtitle: "أدخل رمز PIN المكوّن من 4 أرقام لفتح هذا البروفايل",
    pinWrongError: "رمز PIN غير صحيح. حاول مجدداً.",
    pinLockedOutPrefix: "محاولات خاطئة كثيرة. حاول مجدداً بعد",
    pinSetBtn: "تعيين PIN",
    pinChangeBtn: "تغيير PIN",
    pinRemoveBtn: "إزالة PIN",
    pinCurrentSubtitle: "أدخل رمز PIN الحالي (4 أرقام)",
    pinNewSubtitle: "اختر رمز PIN جديداً (4 أرقام)",
    pinConfirmSubtitle: "أعد إدخال رمز PIN الجديد للتأكيد",
    pinMismatchError: "الرمزان غير متطابقين. حاول مجدداً.",
    pinSectionTitle: "رمز PIN للبروفايل",
    pinEnabledDesc: "يُطلب الرمز عند كل تشغيل للتطبيق وعند التبديل إلى هذا البروفايل.",
    pinDisabledDesc: "لا يوجد رمز PIN. يمكن لأي شخص على هذا الجهاز فتح البروفايل.",
    editProfileTitle: "تعديل البروفايل",
    editProfilesBtn: "تعديل البروفايلات",
    doneEditingBtn: "إنهاء التعديل",
    ringColorLabel: "لون حلقة الصورة",
    saveChangesBtn: "حفظ التغييرات",
    deleteProfileBtn: "حذف البروفايل",
    deleteProfileConfirmTitle: "حذف هذا البروفايل؟",
    deleteProfileConfirmBody: "سيتم حذف هذا البروفايل من حسابك ولن تظهر مفضلته أو سجل مشاهدته.",
    debridSectionTitle: "خدمات Debrid",
    debridConnected: "متصل",
    debridNotConnected: "غير متصل",
    debridInvalidKey: "مفتاح غير صالح",
    debridKeyPlaceholder: "أدخل مفتاح API",
    debridSaveBtn: "حفظ",
    debridRemoveBtn: "إزالة",
    debridDaysRemaining: "يوم متبقٍ",
    debridExpired: "منتهي الصلاحية",
    debridLocalOnlyNote: "محفوظ على هذا الجهاز. أضف مفتاح Debrid مرة واحدة من التلفاز أو الهاتف لمزامنته.",
    debridCloudTitle: "سحابة Debrid",
    debridCloudQueue: "قائمة الانتظار (جاري التحميل / غير مخزّن)",
    debridCloudReady: "جاهز للتشغيل",
    debridCloudEmpty: "لا توجد عناصر سحابية في خدمات Debrid المتصلة.",
    debridCloudLoading: "جاري تحميل مكتبة Debrid السحابية…",
    debridResolvingStream: "جاري تجهيز الرابط عبر Debrid…",
    debridResolveFailed: "تعذّر تجهيز رابط التورنت عبر خدمات Debrid المتصلة.",
    mediaServersTab: "خوادم الوسائط",
    mediaServersTitle: "خوادم الوسائط الشخصية",
    mediaServersDesc: "اربط خادم Jellyfin أو Emby أو Plex أو WebDAV الخاص بك. تبقى بيانات الدخول مشفّرة داخل Quern ولا تُكشف أبداً.",
    mediaServerAddBtn: "إضافة خادم",
    mediaServerEditBtn: "تعديل",
    mediaServerTestSaveBtn: "اختبار وحفظ",
    mediaServerTesting: "جاري اختبار الاتصال…",
    mediaServerNameLabel: "اسم الخادم",
    mediaServerTypeLabel: "نوع الخادم",
    mediaServerUrlLabel: "رابط الخادم",
    mediaServerUserLabel: "اسم المستخدم",
    mediaServerPasswordLabel: "كلمة المرور",
    mediaServerTokenLabel: "رمز الوصول / المفتاح",
    mediaServerKeepSecretHint: "اتركه فارغاً للاحتفاظ ببيانات الدخول المحفوظة حالياً.",
    mediaServerEmpty: "لا توجد خوادم وسائط شخصية مضافة بعد.",
    mediaServerDeleteConfirm: "هل تريد إزالة هذا الخادم من Quern؟",
    mediaServerBrowseFiles: "تصفح الملفات",
    mediaServerLocalOnlyNote: "محفوظ على هذا الجهاز. أضف خادماً أو مفتاحاً مرة واحدة من التلفاز أو الهاتف لمزامنته.",
    mediaServerExternalDisabled: "المشغّل الخارجي معطّل لبث خوادم الوسائط الشخصية حتى تبقى بيانات الدخول محمية داخل Quern.",
    webdavUpFolder: "المجلد الأعلى",
    webdavEmptyFolder: "لا توجد مجلدات فرعية أو ملفات فيديو في هذا المجلد.",
    cwRemoveBtn: "إزالة من أكمل المشاهدة",
    cwMarkWatchedBtn: "تحديد كمشاهَد",
    cwNextUpBadge: "الحلقة التالية",
    heroMinLeft: "د متبقية",
    collectionAddTmdbDiscover: "إضافة مجلد TMDB Discover",
    collectionAddTmdbList: "إضافة مجلد قائمة TMDB",
    collectionFolderEmpty: "لا توجد عناوين في هذا المجلد.",
    collectionSearchPlaceholder: "ابحث عن تصنيف أو استوديو أو شبكة…",
    collectionListIdPlaceholder: "معرّف قائمة TMDB (رقم)",
    moreLikeThisTitle: "أعمال مشابهة",
    trailersTitle: "الإعلانات",
    watchTrailerBtn: "الإعلان التشويقي",
    markWatchedBtn: "تمييز كمُشاهَد",
    markUnwatchedBtn: "تمييز كغير مُشاهَد",
    markSeasonWatchedBtn: "تمييز الموسم كمُشاهَد",
    markSeasonUnwatchedBtn: "تمييز الموسم كغير مُشاهَد",
    watchedBadgeLabel: "مُشاهَد",
    moreOptionsBtn: "المزيد من الخيارات",
    castTitlesEmpty: "لا توجد أعمال لهذا الممثل.",
    retryBtn: "إعادة المحاولة",
    episodesLoadFailed: "لم يتم تحميل الحلقات.",
    spoilerShieldLabel: "إخفاء حرق الحلقات",
    spoilerShieldDesc: "يخفي صور وعناوين الحلقات التي لم تشاهدها بعد حتى لا يحرق عليك الأحداث.",
    spoilerHiddenLabel: "تم إخفاء الحرق",
    previouslyOnTitle: "سابقاً في",
    seasonCompleteTitle: "انتهى الموسم!",
    seasonCompleteDesc: "شاهدت آخر حلقة متوفرة في هذا الموسم.",
    seasonCompleteBack: "رجوع للتفاصيل",
    seasonCompleteReplay: "إعادة الحلقة",
    workedBeforeBadge: "عمل سابقاً",
    preferredAddonBadge: "المصدر المفضّل",
    sessionExpiredTitle: "انتهت صلاحية الجلسة — أدخل كلمة المرور",
    sessionExpiredDesc: "بياناتك المحلية وتعديلاتك غير المتزامنة محفوظة. أدخل كلمة المرور لاستئناف المزامنة.",
    signInAgainBtn: "تسجيل الدخول مجدداً",
    skipIntroBtn: "تخطي المقدمة",
    skipRecapBtn: "تخطي الملخص",
    skipCreditsBtn: "تخطي الشارة",
    segmentRecapLabel: "الملخص",
    segmentIntroLabel: "المقدمة",
    segmentCreditsLabel: "الشارة",
    segmentMainLabel: "المحتوى",
    skipIntroSettingLabel: "تخطي المقدمة",
    skipIntroSettingDesc: "يعرض زر تخطي المقدمة من الفصول أو التوقيتات عبر الإنترنت أو علامتك اليدوية.",
    introDbLookupLabel: "توقيتات المقدمة عبر الإنترنت (IntroDB)",
    introDbLookupDesc: "يرسل معرف IMDb ورقم الحلقة إلى introdb.app للعثور على أوقات المقدمة والشارة.",
    skipOutroSettingLabel: "زر الحلقة التالية",
    skipOutroSettingDesc: "يظهر زر الحلقة التالية قرب النهاية اعتماداً على توقيت الشارة عند توفره.",
    introDbOdblCredit: "توقيتات التخطي: IntroDB (introdb.app)، رخصة ODbL",
    nextEpisodeTitle: "الحلقة التالية",
    playNowBtn: "تشغيل الآن",
    startingInSec: "يبدأ خلال {s} ث",
    stillWatchingTitle: "هل ما زلت تشاهد؟",
    stillWatchingBody: "سيتوقف التشغيل خلال {s} ثانية في حال عدم الاستجابة.",
    keepWatchingBtn: "متابعة المشاهدة",
    stopPlaybackBtn: "إيقاف",
    stillWatchingSettingLabel: "السؤال إن كنت ما زلت تشاهد",
    stillWatchingCountLabel: "اسأل بعد عدد الحلقات المتتالية",
    episodesCountSuffix: "{n} حلقات",
    pressEscAgainToExit: "اضغط Esc مرة أخرى للخروج",
    playerEpisodesBtn: "الحلقات",
    seekPreviewsLabel: "مصغرات المعاينة عند التقديم",
    seekPreviewsDesc: "عرض صور مصغّرة للمعاينة أثناء التمرير على شريط الوقت.",
    nextEpisodeStreamMissing: "تعذّر إيجاد مصدر تلقائي للحلقة {ep}.",
    searchConnectionError: "تعذّر الوصول إلى أي مصدر بحث. تحقّق من الاتصال وحاول مجدداً.",
    navDiscover: "استكشف",
    discoverTitle: "استكشف",
    discoverMovies: "أفلام",
    discoverSeries: "مسلسلات",
    discoverAnime: "أنمي",
    discoverAddonAll: "كل الإضافات",
    discoverGenreAll: "كل التصنيفات",
    discoverLanguageAll: "كل اللغات",
    discoverYearAll: "كل السنوات",
    discoverBefore1980: "قبل 1980",
    discoverNoAddonsTitle: "لا توجد قوائم استكشاف متاحة",
    discoverNoAddonsBody: "ثبّت أو فعّل إضافة تحتوي على قوائم لتصفّح الأفلام والمسلسلات والأنمي هنا.",
    discoverOpenAddonsBtn: "فتح الإضافات",
    discoverChooseLanguageTitle: "اختر لغة",
    discoverChooseLanguageBody: "اختر لغة من الأعلى لعرض العناوين لهذا الفلتر.",
    discoverLoadMoreBtn: "تحميل المزيد",
    discoverRetryFailedBtn: "إعادة المحاولة للفاشلة",
    discoverEmptyText: "لا توجد عناوين مطابقة لهذه الفلاتر حالياً.",
    newEpisodeBadge: "جديد",
    newEpisodesTodayTitle: "حلقات جديدة",
    keyMismatchTitle: "تغيّر مفتاح تشفير الحساب",
    keyMismatchNewerDesc: "تعذّرت قراءة بعض البيانات المشفّرة بكلمة المرور الحالية. أعد إدخال كلمة المرور المستخدمة على أجهزتك الأخرى.",
    keyMismatchStartFreshDesc: "تعذّرت قراءة بيانات مشفّرة قديمة بكلمة المرور الحالية. تحقق من أجهزتك الأخرى أولاً قبل البدء من جديد.",
    startFreshBtn: "ابدأ من جديد بهذا الجهاز",
    startFreshWarning: "تحقق أولاً إن كان هناك تلفاز أو هاتف آخر لا يزال يحتفظ ببياناتك. سيتم استبدال الإضافات والملحقات والمفاتيح وسجل المشاهدة القديمة غير المقروءة بما على هذا الجهاز، حتى لو كان فارغاً.",
    startFreshConfirmBtn: "استبدال البيانات غير المقروءة",
    fullBackupTitle: "نسخة احتياطية كاملة (quern-backup v1)",
    fullBackupDesc: "صدّر أو استعد إعدادك الكامل بصيغة متوافقة مع Quern على Android TV والهاتف.",
    fullBackupIncludeKeys: "تضمين المفاتيح وكلمات المرور (يشفّر الملف بالكامل)",
    fullBackupPassword: "كلمة مرور النسخة",
    fullBackupPasswordRepeat: "تأكيد كلمة المرور",
    fullBackupLinkWarning: "قد تحتوي روابط الإضافات على مفاتيحك الشخصية. احفظ الملف في مكان خاص أو أضف كلمة مرور.",
    fullBackupExportBtn: "تصدير نسخة كاملة",
    fullBackupImportBtn: "فتح ملف نسخة احتياطية",
    fullBackupUnlockBtn: "فك قفل النسخة",
    fullBackupUnlockedMsg: "تم فك قفل النسخة. المفاتيح مضمّنة.",
    fullBackupMergeBtn: "دمج (الافتراضي)",
    fullBackupReplaceBtn: "استبدال البيانات على هذا الجهاز",
    fullBackupReplaceWarning: "سيتم مسح جميع البيانات المحلية أولاً، بما فيها المفاتيح. يبقى تسجيل الدخول محفوظاً. اكتب Replace للتأكيد.",
    fullBackupReplacePlaceholder: "اكتب Replace",
    fullBackupSkippedLabel: "الأقسام المتخطّاة",
    fullBackupSavedMsg: "تم حفظ النسخة الاحتياطية.",
    fullBackupHasKeysLegacy: "نسخة قديمة. كلمة المرور الخاطئة تتخطى المفاتيح في الدمج وتلغي الاستبدال.",
    fullBackupWithoutKeys: "لا يوجد قسم مفاتيح منفصل. قد تحتوي روابط الإضافات على مفاتيح.",
    fullBackupWrongPassword: "كلمة مرور خاطئة أو ملف تالف. لم يتغيّر شيء.",
    quern1Title: "رمز المزامنة المحمول (QUERN1:)",
    quern1Desc: "يشارك روابط الإضافات المفعّلة وبعض إعدادات الشكل واللغة فقط. بدون مفاتيح Debrid أو خوادم أو بروفايلات أو سجل.",
    quern1ExportBtn: "إنشاء رمز QUERN1",
    quern1ImportBtn: "استيراد رمز QUERN1",
    quern1Placeholder: "الصق رمز QUERN1:...",
    quern1CopiedMsg: "تم إنشاء رمز QUERN1 ونسخه.",
    stremioImportTitle: "استيراد من حساب Stremio",
    stremioImportDesc: "استورد الإضافات والمكتبة وتقدّم المشاهدة عبر البريد وكلمة المرور أو AuthKey. لا يتم حفظ بيانات الدخول.",
    stremioEmailLabel: "بريد Stremio",
    stremioPasswordLabel: "كلمة مرور Stremio",
    stremioAuthKeyLabel: "أو Stremio AuthKey",
    stremioImportBtn: "استيراد من Stremio",
    appIconTitle: "أيقونة التطبيق",
    appIconDesc: "اختر الأيقونة الظاهرة في شريط المهام و Alt+Tab. مستقلة عن الثيم.",
    appIconExeNote: "يُطبّق التغيير فوراً أثناء التشغيل. أيقونة الاختصار وملف .exe تتغيّر فقط مع تثبيت جديد.",
    aboutTagline: "مشغّل وسائط أصلي لنظام Windows (عميل فقط)",
    aboutTechDetailsLabel: "تفاصيل تقنية",
    updateCardTitle: "التحديثات",
    updateCurrentVersionLabel: "الإصدار الحالي",
    updateLatestVersionLabel: "أحدث إصدار متاح",
    updateChannelLabel: "قناة التحديثات",
    updateChannelStable: "مستقر (Stable)",
    updateChannelBeta: "تجريبي (Beta، يشمل الإصدارات المسبقة)",
    updateCheckNowBtn: "التحقق الآن",
    updateCheckingLabel: "جارٍ التحقق من التحديثات…",
    updateAvailableTitle: "تحديث متاح: v{version}",
    updateUpToDate: "التطبيق محدّث إلى آخر إصدار.",
    updateFoundStatus: "الإصدار v{version} متاح الآن.",
    updateErrorRateLimit: "تم بلوغ حد طلبات GitHub. حاول مجدداً لاحقاً.",
    updateErrorNetwork: "تعذّر التحقق من التحديثات. تحقق من الاتصال وحاول مجدداً.",
    updateBtn: "تحديث",
    updateDownloadReadyBtn: "تثبيت التحديث",
    updateWhatsNewBtn: "ما الجديد",
    updateLaterBtn: "لاحقاً",
    updateCancelBtn: "إلغاء",
    updateCloseBtn: "إغلاق",
    updateRetryBtn: "إعادة المحاولة",
    updateInstallNowBtn: "تثبيت الآن",
    updateDownloadingLabel: "جارٍ التنزيل… {pct}% ({size})",
    updateBannerTitle: "يتوفر تحديث Quern Windows v{version}",
    updateBannerSubtitle: "اعرض الجديد في الإصدار أو نزّل ملف التثبيت.",
    updateWhatsNewTitle: "ما الجديد في v{version}",
    updateWhatsNewAfterLabel: "عرض «ما الجديد» بعد التحديث",
    updateWhatsNewAfterDesc: "إظهار ملاحظات الإصدار مرة واحدة عند أول تشغيل بعد التحديث.",
    updateWhatsNewEmpty: "لا توجد ملاحظات إصدار لهذا التحديث.",
    updateGotItBtn: "حسناً",
    updatePrereleaseBadge: "نسخة تجريبية",
    updateInstallConfirmTitle: "تثبيت Quern Windows v{version}؟",
    updateInstallConfirmBody: "سيتم فتح معالج التثبيت وإغلاق Quern لاستبدال الملفات. لن يتم التثبيت بصمت.",
    updateSmartScreenNote: "قد يعرض Windows تحذير SmartScreen لأن ملف التثبيت غير موقّع رقمياً. إذا ظهر التحذير اختر مزيد من المعلومات ثم تشغيل على أي حال.",
    updateErrorDownloadFailed: "فشل التنزيل. حاول مجدداً.",
    updateErrorSizeMismatch: "حجم الملف المنزّل لا يطابق الإصدار. تم حذف الملف.",
    updateErrorDigestMismatch: "فشل التحقق من بصمة SHA-256 للملف المنزّل. تم حذف الملف.",
    updateErrorInvalidHost: "تم حظر التنزيل: إعادة التوجيه خارج نطاق GitHub.",
    updateErrorInstallerUnavailable: "ملف التثبيت الذي تم التحقق منه غير متاح.",
    smtcToggleLabel: "أزرار الوسائط في Windows",
    smtcToggleDesc: "عرض معلومات التشغيل في Windows والتحكم بالمفاتيح الخاصة بالوسائط أو سماعات Bluetooth.",
    prefAudioLangLabel: "لغة الصوت المفضّلة",
    prefAudioLangDesc: "تُستخدم عندما لا يكون للمسلسل اختيار صوت محفوظ. الصوت الأصلي يُبقي المسار الافتراضي.",
    audioLangOriginal: "الصوت الأصلي",
    shortcutsTitle: "اختصارات لوحة المفاتيح",
    shortcutsGroupPlayer: "المشغّل",
    shortcutsGroupNavigation: "التنقّل",
    shortcutsGroupApp: "التطبيق",
    shortcutPlayPause: "تشغيل / إيقاف مؤقت",
    shortcutSeekBack: "تقديم للخلف",
    shortcutSeekForward: "تقديم للأمام",
    shortcutVolumeUp: "رفع الصوت",
    shortcutVolumeDown: "خفض الصوت",
    shortcutMute: "كتم / إلغاء الكتم",
    shortcutFullscreen: "تبديل ملء الشاشة",
    shortcutSubtitles: "قائمة الترجمة",
    shortcutAudio: "قائمة مسارات الصوت",
    shortcutNextEpisode: "الحلقة التالية",
    shortcutSpeedDown: "تقليل السرعة",
    shortcutSpeedUp: "زيادة السرعة",
    shortcutPlaybackInfo: "معلومات التشغيل",
    shortcutBackExit: "إغلاق طبقة / الخروج من المشغّل",
    shortcutFocusSearch: "الانتقال إلى البحث",
    shortcutExitOrClose: "الخروج من ملء الشاشة / إغلاق النافذة",
    shortcutOpenHelp: "عرض اختصارات لوحة المفاتيح",
    traySectionTitle: "شريط النظام وبدء التشغيل",
    closeToTrayLabel: "زر الإغلاق يصغّر إلى شريط النظام",
    closeToTrayDesc: "إبقاء Quern يعمل في منطقة الإشعارات بدلاً من إغلاقه.",
    keepPlayingInTrayLabel: "مواصلة التشغيل عند الإغلاق إلى الشريط",
    keepPlayingInTrayDesc: "استمرار التشغيل في الخلفية عند تصغير النافذة إلى الشريط.",
    startWithWindowsLabel: "التشغيل مع Windows",
    startWithWindowsDesc: "فتح Quern مصغّراً في الشريط عند تسجيل الدخول (للمستخدم الحالي بدون صلاحيات مدير).",
    startWithWindowsSafeMode: "معطّل أثناء تفعيل الوضع الآمن.",
    quitQuernBtn: "إنهاء Quern",
    trayOpenLabel: "فتح Quern",
    trayPauseLabel: "إيقاف مؤقت",
    trayResumeLabel: "استئناف",
    trayPauseResumeLabel: "إيقاف مؤقت / استئناف",
    trayQuitLabel: "إنهاء",
    trayFirstHideNotice: "لا يزال Quern يعمل في شريط النظام.\nانقر على أيقونة الشريط لإعادة الفتح، أو انقر بزر الماوس الأيمن واختر إنهاء للخروج.",
    linksSectionTitle: "روابط المتصفح",
    linksQuernRegisteredDesc: "تُفتح روابط quern:// تلقائياً في Quern (روابط إضافات manifest فقط وبموافقتك قبل التثبيت).",
    stremioHandlerLabel: "فتح روابط stremio:// عبر Quern",
    stremioHandlerDesc: "متوقف افتراضياً لعدم سحب الارتباط من تطبيق Stremio. إيقافه يعيد التطبيق السابق.",
    stremioReplaceTitle: "استبدال معالج روابط stremio:// الحالي؟",
    stremioReplaceBody: "يوجد تطبيق آخر مسجّل لفتح روابط stremio:// حالياً. سيحفظه Quern ويعيده عند إيقاف هذا الخيار.",
    stremioReplaceConfirmBtn: "استبدال المعالج",
    deepLinkNoticeTitle: "لم يتم فتح الرابط",
    deepLinkUnsupportedMsg: "نوع هذا الرابط غير مدعوم. يمكن فتح روابط manifest الخاصة بالإضافات فقط.",
    deepLinkRejectedMsg: "تم رفض هذا الرابط لأنه غير صالح أو طويل جداً أو لا يشير إلى مضيف HTTPS عام.",
    deepLinkAddonTitle: "فتح رابط إضافة؟",
    deepLinkConfirmFetchBody: "لم يتم جلب أو تثبيت أي شيء بعد. تحقق من المضيف والرابط قبل تحميل ملف الإضافة.",
    deepLinkConfirmInstallBody: "راجع تفاصيل الإضافة أدناه. لن يتم التثبيت إلا بعد الضغط على تثبيت.",
    deepLinkHostLabel: "المضيف",
    deepLinkUrlLabel: "رابط HTTPS لملف Manifest",
    deepLinkPreviewBtn: "عرض المعاينة",
    deepLinkInstallBtn: "تثبيت الإضافة",
  },
};

export const STRINGS: Record<EffectiveLang, QuernStrings> = {
  en: RAW_STRINGS.en,
  ar: { ...RAW_STRINGS.en, ...RAW_STRINGS.ar },
  fr: { ...RAW_STRINGS.en, ...FR_STRINGS },
  es: { ...RAW_STRINGS.en, ...ES_STRINGS },
  de: { ...RAW_STRINGS.en, ...DE_STRINGS },
  tr: { ...RAW_STRINGS.en, ...TR_STRINGS },
  ru: { ...RAW_STRINGS.en, ...RU_STRINGS },
  pt: { ...RAW_STRINGS.en, ...PT_STRINGS },
};

/** Returns complete strings for `lang` with automatic runtime fallback to English. */
export function getStrings(lang: string | null | undefined, systemLocale?: string): QuernStrings {
  const effective = resolveEffectiveLang(lang, systemLocale);
  return STRINGS[effective] ?? STRINGS.en;
}
