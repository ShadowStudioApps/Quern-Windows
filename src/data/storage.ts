import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  AddonLinkPreview,
  DeepLinkAction,
  DEFAULT_LINK_SETTINGS,
  PublicLinkSettings,
} from "./deepLinkPolicy";
import { DetectedSkipSegments } from "./skipSegments";
import {
  DEFAULT_UPDATE_STATE,
  PublicUpdateState,
  UpdateChannel,
  UpdateProgressSnapshot,
} from "./updatePolicy";
import { resolveAppIconOption } from "./appIcons";
import { resolveAudioLanguage } from "./seriesPreferences";
import { migrateBackgroundKey, resolveThemePreset } from "./themes";
import {
  AccountSyncResult,
  CatalogRow,
  CrashRecoverySnapshot,
  DEFAULT_DESKTOP_STATE,
  DEFAULT_HOME_PREFS,
  DEFAULT_PLAYBACK_PREFS,
  DEFAULT_SUBTITLE_PREFS,
  DesktopRuntimeInfo,
  DesktopState,
  MediaDetail,
  MediaItem,
  MpvStateSnapshot,
  PublicAccountState,
  SafeModeState,
  StreamSource,
  SubtitleCue,
  SubtitleTrack,
} from "../model/state";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function normalizeLoadedState(loaded: Partial<DesktopState>): DesktopState {
  const accentColor =
    typeof (loaded as { accentColor?: unknown }).accentColor === "string"
      ? (loaded as { accentColor?: string }).accentColor
      : null;
  const profiles = (loaded.profiles ?? DEFAULT_DESKTOP_STATE.profiles).map((p) => {
    const migrated = migrateBackgroundKey(p.backgroundKey);
    return migrated !== p.backgroundKey ? { ...p, backgroundKey: migrated ?? null } : p;
  });
  return {
    ...DEFAULT_DESKTOP_STATE,
    ...loaded,
    theme: resolveThemePreset(loaded.theme, accentColor),
    appIcon: resolveAppIconOption(loaded.appIcon),
    amoledPureBlack: Boolean(loaded.amoledPureBlack),
    profiles,
    navigationStyle: loaded.navigationStyle ?? "SIDEBAR_LEFT",
    sidebarAutoHide: Boolean(loaded.sidebarAutoHide),
    addons: loaded.addons ?? [],
    hiddenCatalogKeys: loaded.hiddenCatalogKeys ?? [],
    homeRowOrder: loaded.homeRowOrder ?? [],
    collections: loaded.collections ?? [],
    pluginsEnabled: loaded.pluginsEnabled ?? true,
    pluginRepos: loaded.pluginRepos ?? [],
    favorites: loaded.favorites ?? [],
    progress: loaded.progress ?? [],
    sourceMemory: loaded.sourceMemory ?? [],
    subtitlePrefs: { ...DEFAULT_SUBTITLE_PREFS, ...(loaded.subtitlePrefs ?? {}) },
    playbackPrefs: {
      ...DEFAULT_PLAYBACK_PREFS,
      ...(loaded.playbackPrefs ?? {}),
      audioLanguage: resolveAudioLanguage(loaded.playbackPrefs?.audioLanguage),
    },
    homePrefs: { ...DEFAULT_HOME_PREFS, ...(loaded.homePrefs ?? {}) },
  };
}

export async function loadDesktopState(): Promise<DesktopState> {
  if (!isTauriRuntime()) return DEFAULT_DESKTOP_STATE;
  try {
    const loaded = await invoke<DesktopState>("load_desktop_state");
    return normalizeLoadedState(loaded);
  } catch {
    return DEFAULT_DESKTOP_STATE;
  }
}

export async function saveDesktopState(state: DesktopState): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("save_desktop_state", { state });
  } catch {
    // ignore
  }
}

export async function profileSetPin(
  profileId: string,
  newPin: string,
  currentPin?: string
): Promise<DesktopState> {
  const res = await invoke<DesktopState>("profile_set_pin", {
    profileId,
    newPin,
    currentPin: currentPin ?? null,
  });
  return normalizeLoadedState(res);
}

export async function profileRemovePin(
  profileId: string,
  currentPin: string
): Promise<DesktopState> {
  const res = await invoke<DesktopState>("profile_remove_pin", {
    profileId,
    currentPin,
  });
  return normalizeLoadedState(res);
}

export async function profileVerifyPin(
  profileId: string,
  rawPin: string
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("profile_verify_pin", { profileId, rawPin });
}

export async function recordFavoriteDeletion(
  profileId: string,
  contentId: string,
  deletedAt?: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("record_favorite_deletion", { profileId, contentId, deletedAt });
  } catch {
    // ignore
  }
}

export async function recordProgressDeletions(items: [string, string][]): Promise<void> {
  if (!isTauriRuntime() || items.length === 0) return;
  try {
    await invoke("record_progress_deletions", { items });
  } catch {
    // ignore
  }
}

export async function recordPluginRepoDeletion(repoId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("record_plugin_repo_deletion", { repoId });
  } catch {
    // ignore
  }
}

export async function getRuntimeInfo(): Promise<DesktopRuntimeInfo> {
  if (!isTauriRuntime()) {
    return {
      appVersion: "1.0.0",
      platform: "windows",
      dataDir: "%APPDATA%\\Quern",
      syncSection: "settings_desktop",
      detectedExternalPlayer: null,
    };
  }
  return invoke<DesktopRuntimeInfo>("get_runtime_info");
}

export async function getAccountState(): Promise<PublicAccountState> {
  if (!isTauriRuntime()) {
    return {
      isSignedIn: false,
      email: "",
      userId: "",
      lastSyncAt: 0,
      syncedAddonsCount: 0,
      syncedProfilesCount: 0,
    };
  }
  return invoke<PublicAccountState>("get_account_state");
}

export async function accountSignIn(email: string, password: string): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_sign_in", { email, password });
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountReauthenticate(password: string): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_reauthenticate", { password });
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountConfirmStartFresh(
  generation: number,
  revisions: Record<string, number>
): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_confirm_start_fresh", {
    generation,
    revisions,
  });
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountSyncNow(): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_sync_now");
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountPushPending(): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_push_pending");
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountSignOut(force = false): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_sign_out", { force });
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function accountDelete(): Promise<AccountSyncResult> {
  const res = await invoke<AccountSyncResult>("account_delete");
  return {
    account: res.account,
    state: normalizeLoadedState(res.state),
    stateChanged: Boolean(res.stateChanged),
    sectionErrors: res.sectionErrors ?? [],
  };
}

export async function installAddonUrl(manifestUrl: string): Promise<DesktopState> {
  const res = await invoke<DesktopState>("install_addon_url", { manifestUrl });
  return normalizeLoadedState(res);
}

export async function refreshAllAddons(): Promise<DesktopState> {
  const res = await invoke<DesktopState>("refresh_all_addons");
  return normalizeLoadedState(res);
}

export async function fetchHomeCatalogs(): Promise<CatalogRow[]> {
  return invoke<CatalogRow[]>("fetch_home_catalogs");
}

export async function searchAllAddons(query: string): Promise<MediaItem[]> {
  return invoke<MediaItem[]>("search_all_addons", { query });
}

export async function getMediaDetail(mediaType: string, id: string): Promise<MediaDetail> {
  return invoke<MediaDetail>("get_media_detail", { mediaType, id });
}

export async function getMediaStreams(mediaType: string, streamId: string): Promise<StreamSource[]> {
  return invoke<StreamSource[]>("get_media_streams", { mediaType, streamId });
}

export async function getMediaSubtitles(mediaType: string, streamId: string): Promise<SubtitleTrack[]> {
  return invoke<SubtitleTrack[]>("get_media_subtitles", { mediaType, streamId });
}

export async function loadSubtitleCues(url: string): Promise<SubtitleCue[]> {
  return invoke<SubtitleCue[]>("load_subtitle_cues", { url });
}

export async function parseLocalSubtitle(content: string): Promise<SubtitleCue[]> {
  return invoke<SubtitleCue[]>("parse_local_subtitle", { content });
}

// --- Plugins (v1.11.0) ---
export async function installPluginRepo(manifestUrl: string): Promise<DesktopState> {
  const res = await invoke<DesktopState>("install_plugin_repo", { manifestUrl });
  return normalizeLoadedState(res);
}

export async function refreshPluginRepos(): Promise<DesktopState> {
  const res = await invoke<DesktopState>("refresh_plugin_repos");
  return normalizeLoadedState(res);
}

export async function getPluginScript(scriptUrl: string, sha256: string | null): Promise<string> {
  return invoke<string>("get_plugin_script", { scriptUrl, sha256 });
}

export interface PluginFetchResponse {
  status: number;
  ok: boolean;
  body: string;
  headers: Record<string, string>;
}

export async function pluginFetch(
  repoId: string,
  pluginId: string,
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | null
): Promise<PluginFetchResponse> {
  return invoke<PluginFetchResponse>("plugin_fetch", {
    repoId,
    pluginId,
    url,
    method,
    headers,
    body,
  });
}

// --- Stability, Safe Mode & Diagnostics (v1.12.0) ---
export async function getSafeModeStatus(): Promise<SafeModeState> {
  if (!isTauriRuntime()) {
    return {
      earlyCrashCount: 0,
      lastLaunchMs: 0,
      lastCrashMs: 0,
      safeModeActive: false,
      homeStableReached: true,
    };
  }
  return invoke<SafeModeState>("get_safe_mode_status");
}

export async function markHomeStable(): Promise<SafeModeState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SafeModeState>("mark_home_stable");
}

export async function prepareNormalRestart(): Promise<SafeModeState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SafeModeState>("prepare_normal_restart");
}

export async function recordCrash(
  threadName: string,
  exceptionClass: string,
  message: string,
  stackTrace: string,
  inDetails: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("record_crash", {
      threadName,
      exceptionClass,
      message,
      stackTrace,
      inDetails,
    });
  } catch {
    // ignore
  }
}

export async function recordLocalMetric(
  eventType: string,
  durationMs: number | null,
  detail: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("record_local_metric", { eventType, durationMs, detail });
  } catch {
    // ignore
  }
}

export async function saveCrashRecovery(
  tab: string,
  detailId: string | null,
  detailType: string | null
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("save_crash_recovery", { tab, detailId, detailType });
  } catch {
    // ignore
  }
}

export async function consumeCrashRecovery(): Promise<CrashRecoverySnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<CrashRecoverySnapshot>("consume_crash_recovery");
  } catch {
    return null;
  }
}

export async function buildDiagnosticReport(): Promise<string> {
  if (!isTauriRuntime()) return "Quern Windows Diagnostic Report (browser preview)";
  return invoke<string>("build_diagnostic_report");
}

export async function setWindowAppIcon(appIcon: string): Promise<string> {
  if (!isTauriRuntime()) return appIcon;
  return invoke<string>("set_window_app_icon", { appIcon });
}

export async function exportStateBackup(): Promise<string> {
  return invoke<string>("export_state_backup");
}

export async function importStateBackup(json: string): Promise<DesktopState> {
  const res = await invoke<DesktopState>("import_state_backup", { json });
  return normalizeLoadedState(res);
}

// --- Native mpv IPC ---
export async function mpvIsAvailable(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("mpv_is_available");
  } catch {
    return false;
  }
}

export async function mpvPlay(
  url: string,
  startSec: number,
  speed: number,
  volume: number
): Promise<void> {
  return invoke<void>("mpv_play", { url, startSec, speed, volume });
}

export async function mpvStop(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>("mpv_stop");
  } catch {
    // ignore
  }
}

export async function mpvGetState(): Promise<MpvStateSnapshot> {
  return invoke<MpvStateSnapshot>("mpv_get_state");
}

export async function mpvSetPause(paused: boolean): Promise<void> {
  return invoke<void>("mpv_set_pause", { paused });
}

export async function mpvSeek(seconds: number, relative: boolean): Promise<void> {
  return invoke<void>("mpv_seek", { seconds, relative });
}

export async function mpvSetVolume(volume: number, muted: boolean): Promise<void> {
  return invoke<void>("mpv_set_volume", { volume, muted });
}

export async function mpvSetSpeed(speed: number): Promise<void> {
  return invoke<void>("mpv_set_speed", { speed });
}

export async function mpvSetAudioTrack(trackId: number): Promise<void> {
  return invoke<void>("mpv_set_audio_track", { trackId });
}

export async function mpvSetSubTrack(trackId: number | null): Promise<void> {
  return invoke<void>("mpv_set_sub_track", { trackId });
}

export async function mpvSetSubDelay(delaySec: number): Promise<void> {
  return invoke<void>("mpv_set_sub_delay", { delaySec });
}

export async function mpvSyncBounds(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>("mpv_sync_bounds");
  } catch {
    // ignore
  }
}

export async function openInExternalPlayer(
  url: string,
  title: string,
  startSec?: number,
  subtitleUrl?: string | null
): Promise<string> {
  return invoke<string>("open_in_external_player", {
    url,
    title,
    startSec: startSec ?? null,
    subtitleUrl: subtitleUrl ?? null,
  });
}

// --- TMDB (Rust-only key + DPAPI user key + Details enrichment) ---

export interface TmdbPublicStatus {
  hasUserKey: boolean;
  hasSyncedKey: boolean;
  hasBuiltInKey: boolean;
  language: string;
}

export interface TmdbCastMember {
  name: string;
  personId: number;
  photoUrl: string | null;
}

export interface TmdbDetailEnrichment {
  logoUrl: string | null;
  cast: TmdbCastMember[];
}

export async function tmdbGetStatus(): Promise<TmdbPublicStatus> {
  if (!isTauriRuntime()) {
    return { hasUserKey: false, hasSyncedKey: false, hasBuiltInKey: false, language: "en-US" };
  }
  return invoke<TmdbPublicStatus>("tmdb_get_status");
}

export async function tmdbSaveUserConfig(
  apiKey: string,
  language: string
): Promise<TmdbPublicStatus> {
  return invoke<TmdbPublicStatus>("tmdb_save_user_config", { apiKey, language });
}

export async function tmdbTestConnection(apiKey: string): Promise<string> {
  return invoke<string>("tmdb_test_connection", { apiKey });
}

export async function tmdbGetDetailEnrichment(
  mediaType: string,
  id: string,
  language?: string
): Promise<TmdbDetailEnrichment> {
  if (!isTauriRuntime()) return { logoUrl: null, cast: [] };
  try {
    return await invoke<TmdbDetailEnrichment>("tmdb_get_detail_enrichment", {
      mediaType,
      id,
      language: language ?? null,
    });
  } catch {
    return { logoUrl: null, cast: [] };
  }
}

export interface TmdbPersonTitlesResult {
  name: string;
  items: MediaItem[];
}

export async function tmdbGetRecommendations(
  mediaType: string,
  id: string,
  language?: string
): Promise<MediaItem[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<MediaItem[]>("tmdb_get_recommendations", {
      mediaType,
      id,
      language: language ?? null,
    });
  } catch {
    return [];
  }
}

export async function tmdbPersonTitles(
  name: string,
  personId?: number | null
): Promise<TmdbPersonTitlesResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<TmdbPersonTitlesResult | null>("tmdb_person_titles", {
      name,
      personId: personId && personId > 0 ? personId : null,
    });
  } catch {
    return null;
  }
}

export async function tmdbGetTrailerUrl(
  mediaType: string,
  id: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("tmdb_get_trailer_url", { mediaType, id });
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke<void>("open_external_url", { url });
}

// --- Trakt (PC-only DPAPI auth + Device Code + silent scrobble) ---

export interface TraktPublicStatus {
  isAuthenticated: boolean;
  username: string | null;
  hasClientId: boolean;
  hasClientSecret: boolean;
}

export interface TraktDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export interface TraktPollResult {
  status: "pending" | "authorized" | "slow_down" | "expired" | "denied";
  auth: TraktPublicStatus;
}

export async function traktGetStatus(): Promise<TraktPublicStatus> {
  if (!isTauriRuntime()) {
    return { isAuthenticated: false, username: null, hasClientId: false, hasClientSecret: false };
  }
  return invoke<TraktPublicStatus>("trakt_get_status");
}

export async function traktSaveCredentials(
  clientId: string,
  clientSecret: string
): Promise<TraktPublicStatus> {
  return invoke<TraktPublicStatus>("trakt_save_credentials", { clientId, clientSecret });
}

export async function traktRequestDeviceCode(
  clientId: string,
  clientSecret: string
): Promise<TraktDeviceCode> {
  return invoke<TraktDeviceCode>("trakt_request_device_code", { clientId, clientSecret });
}

export async function traktPollDeviceToken(deviceCode: string): Promise<TraktPollResult> {
  return invoke<TraktPollResult>("trakt_poll_device_token", { deviceCode });
}

export async function traktDisconnect(): Promise<TraktPublicStatus> {
  return invoke<TraktPublicStatus>("trakt_disconnect");
}

export async function traktScrobble(
  action: "start" | "pause" | "stop",
  mediaType: string,
  contentId: string,
  progressPercent: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("trakt_scrobble", { action, mediaType, contentId, progressPercent });
  } catch {
    // Silent by design: never interrupt playback
  }
}

// --- Debrid (TorBox, Real-Debrid, AllDebrid, Premiumize — DPAPI keys in Rust only) ---

export type DebridServiceType = "TORBOX" | "REAL_DEBRID" | "ALL_DEBRID" | "PREMIUMIZE";

export const DEBRID_SERVICE_LABELS: Record<DebridServiceType, string> = {
  TORBOX: "TorBox",
  REAL_DEBRID: "Real-Debrid",
  ALL_DEBRID: "AllDebrid",
  PREMIUMIZE: "Premiumize",
};

export interface DebridAccountStatus {
  service: DebridServiceType;
  displayName: string;
  connected: boolean;
  username: string | null;
  plan: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
  syncReady: boolean;
  error: string | null;
}

export interface DebridCloudItem {
  service: DebridServiceType;
  id: string;
  name: string;
  size: number | null;
  status: string;
  progressPercent: number | null;
  ready: boolean;
}

export async function debridConnectedServices(): Promise<DebridServiceType[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<DebridServiceType[]>("debrid_connected_services");
  } catch {
    return [];
  }
}

export async function debridStatusAll(): Promise<DebridAccountStatus[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<DebridAccountStatus[]>("debrid_status_all");
  } catch {
    return [];
  }
}

export async function debridSaveKey(
  service: DebridServiceType,
  key: string
): Promise<DebridAccountStatus> {
  return invoke<DebridAccountStatus>("debrid_save_key", { service, key });
}

export async function debridRemoveKey(service: DebridServiceType): Promise<void> {
  await invoke("debrid_remove_key", { service });
}

export async function debridCheckCached(
  hashes: string[]
): Promise<Record<string, DebridServiceType>> {
  if (!isTauriRuntime() || hashes.length === 0) return {};
  try {
    return await invoke<Record<string, DebridServiceType>>("debrid_check_cached", { hashes });
  } catch {
    return {};
  }
}

export async function debridResolve(
  infoHash: string,
  fileIdx?: number | null,
  preferredService?: DebridServiceType | null
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("debrid_resolve", {
      infoHash,
      fileIdx: fileIdx ?? null,
      preferredService: preferredService ?? null,
    });
  } catch {
    return null;
  }
}

export async function debridCloudList(): Promise<DebridCloudItem[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<DebridCloudItem[]>("debrid_cloud_list");
  } catch {
    return [];
  }
}

export async function debridCloudItemUrl(
  service: DebridServiceType,
  id: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("debrid_cloud_item_url", { service, id });
  } catch {
    return null;
  }
}

// --- Personal Media Servers (Jellyfin, Emby, Plex, WebDAV) ---

export type MediaServerType = "JELLYFIN" | "EMBY" | "PLEX" | "WEBDAV";

export interface PublicMediaServer {
  id: string;
  name: string;
  type: MediaServerType;
  baseUrl: string;
  username: string;
  enabled: boolean;
  hasToken: boolean;
  hasPassword: boolean;
  syncReady: boolean;
}

export interface ServerInput {
  id?: string;
  name: string;
  type: MediaServerType;
  baseUrl: string;
  username?: string;
  password?: string;
  token?: string;
  enabled?: boolean;
}

export interface ServerTestResult {
  success: boolean;
  message: string;
  server: PublicMediaServer | null;
}

export interface WebDavEntry {
  name: string;
  itemId: string;
  path: string;
  isDirectory: boolean;
  isVideo: boolean;
}

export async function serversList(): Promise<PublicMediaServer[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<PublicMediaServer[]>("servers_list");
  } catch {
    return [];
  }
}

export async function serversTestAndSave(input: ServerInput): Promise<ServerTestResult> {
  return invoke<ServerTestResult>("servers_test_and_save", {
    input: {
      id: input.id ?? "",
      name: input.name,
      type: input.type,
      baseUrl: input.baseUrl,
      username: input.username ?? "",
      password: input.password ?? "",
      token: input.token ?? "",
      enabled: input.enabled ?? true,
    },
  });
}

export async function serversSetEnabled(
  id: string,
  enabled: boolean
): Promise<PublicMediaServer[]> {
  return invoke<PublicMediaServer[]>("servers_set_enabled", { id, enabled });
}

export async function serversDelete(id: string): Promise<PublicMediaServer[]> {
  return invoke<PublicMediaServer[]>("servers_delete", { id });
}

export async function serversCatalogRows(): Promise<CatalogRow[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<CatalogRow[]>("servers_catalog_rows");
  } catch {
    return [];
  }
}

export async function serversBrowseWebdav(
  serverId: string,
  pathUrl?: string | null
): Promise<WebDavEntry[]> {
  if (!isTauriRuntime()) return [];
  return invoke<WebDavEntry[]>("servers_browse_webdav", {
    serverId,
    pathUrl: pathUrl ?? null,
  });
}

// --- Home row planning, 6h auto manifest refresh & Collections folders (Step 9) ---

export interface CollectionSourceOption {
  id: string;
  label: string;
  image: string | null;
}

export async function autoRefreshAddonsIfDue(
  safeModeActive: boolean
): Promise<DesktopState | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<DesktopState | null>("auto_refresh_addons_if_due", {
      safeModeActive,
    });
  } catch {
    return null;
  }
}

export async function planHomeRowKeys(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<string[]>("plan_home_row_keys");
  } catch {
    return [];
  }
}

export async function fetchHomeRowsBatch(rowKeys: string[]): Promise<CatalogRow[]> {
  if (!isTauriRuntime() || rowKeys.length === 0) return [];
  try {
    return await invoke<CatalogRow[]>("fetch_home_rows_batch", { rowKeys });
  } catch {
    return [];
  }
}

export async function fetchCollectionFolderItems(
  source: string,
  sourceId: string,
  discoverBy: string,
  mediaType: string,
  sort: string
): Promise<MediaItem[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<MediaItem[]>("fetch_collection_folder_items", {
      source,
      sourceId,
      discoverBy,
      mediaType,
      sort,
    });
  } catch {
    return [];
  }
}

export async function tmdbCollectionDiscoverOptions(
  discoverBy: string,
  mediaType: string,
  query: string
): Promise<CollectionSourceOption[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<CollectionSourceOption[]>("tmdb_collection_discover_options", {
      discoverBy,
      mediaType,
      query,
    });
  } catch {
    return [];
  }
}

export interface SeekPreviewCrop {
  sheetIndex: number;
  srcLeft: number;
  srcTop: number;
  srcWidth: number;
  srcHeight: number;
  sheetCols: number;
  sheetRows: number;
}

export interface SeekPreviewFrameResult {
  dataUrl: string;
  crop: SeekPreviewCrop | null;
}

export async function fetchSeekPreviewFrame(params: {
  streamKey: string;
  streamUrl?: string | null;
  serverId?: string | null;
  serverItemId?: string | null;
  positionMs: number;
  isPlaying: boolean;
  bufferedAheadMs: number;
  codecHint?: string | null;
}): Promise<SeekPreviewFrameResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SeekPreviewFrameResult | null>("seek_preview_fetch_frame", {
      streamKey: params.streamKey,
      streamUrl: params.streamUrl ?? null,
      serverId: params.serverId ?? null,
      serverItemId: params.serverItemId ?? null,
      positionMs: Math.round(params.positionMs),
      isPlaying: params.isPlaying,
      bufferedAheadMs: Math.round(params.bufferedAheadMs),
      codecHint: params.codecHint ?? null,
    });
  } catch {
    return null;
  }
}

export async function cancelSeekPreview(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("seek_preview_cancel");
  } catch {
    // ignore
  }
}

export interface SearchSourceEntry {
  id: string;
  name: string;
}

export interface SearchSourcesList {
  addons: SearchSourceEntry[];
  servers: SearchSourceEntry[];
  hasTmdbKey: boolean;
}

export interface DiscoverPageResult {
  items: MediaItem[];
  rawCount: number;
  lastPage: boolean;
}

export async function discoverFetchAddonPage(params: {
  addonId: string;
  rawType: string;
  catalogId: string;
  genre?: string | null;
  extraParams?: Record<string, string>;
  skip?: number | null;
}): Promise<DiscoverPageResult> {
  if (!isTauriRuntime()) return { items: [], rawCount: 0, lastPage: true };
  return invoke<DiscoverPageResult>("discover_fetch_addon_page", {
    addonId: params.addonId,
    rawType: params.rawType,
    catalogId: params.catalogId,
    genre: params.genre ?? null,
    extraParams: params.extraParams ?? {},
    skip: params.skip ?? null,
  });
}

export async function discoverFetchTmdbPage(params: {
  rawType: string;
  originalLanguage: string;
  genreIds: number[];
  yearFrom?: number | null;
  yearTo?: number | null;
  page: number;
}): Promise<DiscoverPageResult> {
  if (!isTauriRuntime()) return { items: [], rawCount: 0, lastPage: true };
  return invoke<DiscoverPageResult>("discover_fetch_tmdb_page", {
    rawType: params.rawType,
    originalLanguage: params.originalLanguage,
    genreIds: params.genreIds,
    yearFrom: params.yearFrom ?? null,
    yearTo: params.yearTo ?? null,
    page: params.page,
  });
}

export async function listSearchSources(): Promise<SearchSourcesList> {
  if (!isTauriRuntime()) return { addons: [], servers: [], hasTmdbKey: false };
  try {
    return await invoke<SearchSourcesList>("search_list_sources");
  } catch {
    return { addons: [], servers: [], hasTmdbKey: false };
  }
}

export async function searchSingleAddon(addonId: string, query: string): Promise<MediaItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<MediaItem[]>("search_single_addon", { addonId, query });
}

export async function searchSingleServer(serverId: string, query: string): Promise<MediaItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<MediaItem[]>("search_single_server", { serverId, query });
}

export async function searchTmdbTitles(query: string): Promise<MediaItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<MediaItem[]>("search_tmdb_titles", { query });
}

// --- Batch 5: Full backup v1 (Android-compatible) & Step 17 (QUERN1: / Stremio import) ---

export interface BackupExportResult {
  filename: string;
  json: string;
  encrypted: boolean;
  byteSize: number;
}

export interface BackupPreview {
  needsPassword: boolean;
  legacySecrets: boolean;
  isLegacyPcFormat: boolean;
  deviceClass: string;
  appVersion: string;
  profiles: number;
  addons: number;
  favorites: number;
  progress: number;
  servers: number;
  collections: number;
  plugins: number;
  hasSecrets: boolean;
  skipped: string[];
  lockedSecondsRemaining: number;
}

export interface BackupRestoreResult {
  state: DesktopState;
  mode: string;
  skipped: string[];
  appliedSections: string[];
  secretsApplied: boolean;
  failedPart: string | null;
  message: string;
}

export interface CloudImportResult {
  state: DesktopState;
  addonsImported: number;
  libraryImported: number;
  progressImported: number;
  message: string;
}

export async function backupExportV1(
  includeSecrets: boolean,
  password?: string
): Promise<BackupExportResult> {
  if (!isTauriRuntime()) throw new Error("Full backup requires the desktop app.");
  return invoke<BackupExportResult>("backup_export_v1", {
    includeSecrets,
    password: password && password.trim() ? password : null,
  });
}

export async function backupPreview(json: string): Promise<BackupPreview> {
  if (!isTauriRuntime()) throw new Error("Full backup requires the desktop app.");
  return invoke<BackupPreview>("backup_preview", { json });
}

export async function backupUnlockPreview(json: string, password: string): Promise<BackupPreview> {
  if (!isTauriRuntime()) throw new Error("Full backup requires the desktop app.");
  return invoke<BackupPreview>("backup_unlock_preview", { json, password });
}

export async function backupRestoreV1(params: {
  json: string;
  password?: string;
  replace: boolean;
  confirmation: string;
}): Promise<BackupRestoreResult> {
  if (!isTauriRuntime()) throw new Error("Full backup requires the desktop app.");
  const res = await invoke<BackupRestoreResult>("backup_restore_v1", {
    json: params.json,
    password: params.password && params.password.trim() ? params.password : null,
    replace: params.replace,
    confirmation: params.confirmation,
  });
  return { ...res, state: normalizeLoadedState(res.state) };
}

export async function exportQuern1Code(): Promise<string> {
  if (!isTauriRuntime()) throw new Error("Sync code requires the desktop app.");
  return invoke<string>("export_quern1_code");
}

export async function importQuern1Code(code: string): Promise<CloudImportResult> {
  if (!isTauriRuntime()) throw new Error("Sync code requires the desktop app.");
  const res = await invoke<CloudImportResult>("import_quern1_code", { code });
  return { ...res, state: normalizeLoadedState(res.state) };
}

export async function importFromStremio(params: {
  email: string;
  password: string;
  authKey: string;
}): Promise<CloudImportResult> {
  if (!isTauriRuntime()) throw new Error("Stremio import requires the desktop app.");
  const res = await invoke<CloudImportResult>("import_from_stremio", {
    email: params.email,
    password: params.password,
    authKey: params.authKey,
  });
  return { ...res, state: normalizeLoadedState(res.state) };
}

export async function fetchIntroDbSegments(params: {
  imdbId: string;
  mediaType: string;
  season?: number | null;
  episode?: number | null;
  allowSiblingBorrow?: boolean;
}): Promise<DetectedSkipSegments | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<DetectedSkipSegments | null>("introdb_fetch_segments", {
      imdbId: params.imdbId,
      mediaType: params.mediaType,
      season: params.season ?? null,
      episode: params.episode ?? null,
      allowSiblingBorrow: params.allowSiblingBorrow ?? true,
    });
  } catch {
    return null;
  }
}

// =========================================================================
// In-App Updater (Step 16)
// =========================================================================

export async function updateGetState(): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  try {
    return await invoke<PublicUpdateState>("update_get_state");
  } catch {
    return DEFAULT_UPDATE_STATE;
  }
}

export async function updateSetChannel(channel: UpdateChannel): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return { ...DEFAULT_UPDATE_STATE, channel };
  return invoke<PublicUpdateState>("update_set_channel", { channel });
}

export async function updateSetShowWhatsNew(enabled: boolean): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) {
    return { ...DEFAULT_UPDATE_STATE, showWhatsNewAfterUpdate: enabled };
  }
  return invoke<PublicUpdateState>("update_set_show_whats_new", { enabled });
}

export async function updateCheck(manual: boolean): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  return invoke<PublicUpdateState>("update_check", { manual });
}

export async function updateDismiss(version: string): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  return invoke<PublicUpdateState>("update_dismiss", { version });
}

export async function updateDownloadStart(): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  return invoke<PublicUpdateState>("update_download_start");
}

export async function updateDownloadCancel(): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  return invoke<PublicUpdateState>("update_download_cancel");
}

export async function updateInstallAndExit(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_install_and_exit");
}

export async function updateConsumePostUpdate(): Promise<PublicUpdateState> {
  if (!isTauriRuntime()) return DEFAULT_UPDATE_STATE;
  return invoke<PublicUpdateState>("update_consume_post_update");
}

export async function listenUpdateProgress(
  handler: (snap: UpdateProgressSnapshot) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<UpdateProgressSnapshot>("update://progress", (event) => {
    handler(event.payload);
  });
}

// =========================================================================
// Feature 1: Windows Media Controls (SMTC)
// =========================================================================

export type SmtcCommandAction = "play" | "pause" | "stop" | "next" | "previous";

export interface SmtcUpdatePayload {
  active: boolean;
  title: string;
  episodeLabel?: string | null;
  mediaType: string;
  hasNext: boolean;
  paused: boolean;
  positionSec: number;
  durationSec: number;
}

export async function smtcUpdate(payload: SmtcUpdatePayload): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("smtc_update", { payload });
  } catch {
    // ignore
  }
}

export async function smtcClear(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("smtc_clear");
  } catch {
    // ignore
  }
}

export async function listenSmtcCommand(
  handler: (action: SmtcCommandAction) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SmtcCommandAction>("smtc://command", (event) => {
    handler(event.payload);
  });
}

// =========================================================================
// Feature 4: System Tray & Start with Windows
// =========================================================================

export interface PublicTraySettings {
  closeToTray: boolean;
  keepPlayingInTray: boolean;
  startWithWindows: boolean;
  trayNoticeShown: boolean;
  autostartRegistered: boolean;
}

export const DEFAULT_TRAY_SETTINGS: PublicTraySettings = {
  closeToTray: false,
  keepPlayingInTray: false,
  startWithWindows: false,
  trayNoticeShown: false,
  autostartRegistered: false,
};

export async function trayGetSettings(): Promise<PublicTraySettings> {
  if (!isTauriRuntime()) return DEFAULT_TRAY_SETTINGS;
  try {
    return await invoke<PublicTraySettings>("tray_get_settings");
  } catch {
    return DEFAULT_TRAY_SETTINGS;
  }
}

export async function traySetCloseToTray(enabled: boolean): Promise<PublicTraySettings> {
  if (!isTauriRuntime()) return { ...DEFAULT_TRAY_SETTINGS, closeToTray: enabled };
  return invoke<PublicTraySettings>("tray_set_close_to_tray", { enabled });
}

export async function traySetKeepPlayingInTray(enabled: boolean): Promise<PublicTraySettings> {
  if (!isTauriRuntime()) return { ...DEFAULT_TRAY_SETTINGS, keepPlayingInTray: enabled };
  return invoke<PublicTraySettings>("tray_set_keep_playing_in_tray", { enabled });
}

export async function traySetStartWithWindows(enabled: boolean): Promise<PublicTraySettings> {
  if (!isTauriRuntime()) return { ...DEFAULT_TRAY_SETTINGS, startWithWindows: enabled };
  return invoke<PublicTraySettings>("tray_set_start_with_windows", { enabled });
}

export async function traySetPlaybackState(active: boolean, paused: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("tray_set_playback_state", { active, paused });
  } catch {
    // ignore
  }
}

export interface TrayStringsPayload {
  open: string;
  pause: string;
  resume: string;
  pauseResume: string;
  quit: string;
  firstHideNotice: string;
  isRtl: boolean;
}

export async function trayUpdateStrings(strings: TrayStringsPayload): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("tray_update_strings", { strings });
  } catch {
    // ignore
  }
}

export async function trayQuitApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("tray_quit_app");
}

export async function listenTrayTogglePlay(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen("tray://toggle-play", () => handler());
}

export async function listenTrayStopPlayback(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen("tray://stop-playback", () => handler());
}

// =========================================================================
// Feature 5: Browser Links (`quern://`, opt-in `stremio://`)
// =========================================================================

export async function deepLinkConsumePending(): Promise<DeepLinkAction[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<DeepLinkAction[]>("deep_link_consume_pending");
  } catch {
    return [];
  }
}

export async function deepLinkPreviewAddon(rawUrl: string): Promise<AddonLinkPreview> {
  return invoke<AddonLinkPreview>("deep_link_preview_addon", { rawUrl });
}

export async function deepLinkInstallAddon(manifestUrl: string): Promise<DesktopState> {
  const next = await invoke<DesktopState>("deep_link_install_addon", { manifestUrl });
  return normalizeLoadedState(next);
}

export async function deepLinkGetSettings(): Promise<PublicLinkSettings> {
  if (!isTauriRuntime()) return DEFAULT_LINK_SETTINGS;
  try {
    return await invoke<PublicLinkSettings>("deep_link_get_settings");
  } catch {
    return DEFAULT_LINK_SETTINGS;
  }
}

export async function deepLinkSetStremioHandler(
  enabled: boolean,
  confirmedReplace: boolean
): Promise<PublicLinkSettings> {
  if (!isTauriRuntime()) return { ...DEFAULT_LINK_SETTINGS, stremioEnabled: enabled };
  return invoke<PublicLinkSettings>("deep_link_set_stremio_handler", {
    enabled,
    confirmedReplace,
  });
}

export async function listenDeepLink(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen("deep-link://received", () => {
    handler();
  });
}
