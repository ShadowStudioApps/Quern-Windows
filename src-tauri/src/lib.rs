mod account;
mod addons;
mod backup;
mod cloud_import;
mod crypto;
mod debrid;
mod deep_link;
mod introdb;
mod mpv_player;
mod pin;
mod plugins;
mod seek_preview;
mod servers;
mod smtc;
mod stability;
mod sync;
mod tmdb;
mod trakt;
mod tray;
mod updater;
mod window_state;

use account::{
    load_session, reauthenticate_same_account, sign_in_email_password, PublicAccountState,
    PublicFreshStartOffer, SUPABASE_URL,
};
use sync::{
    clear_tombstones_for_live_items, delete_account_remote, is_secrets_sync_ready,
    load_sync_meta, mark_debrid_service_dirty, mark_profile_pin_dirty, mark_server_dirty,
    push_pending_sections_locked,
    record_favorite_deletion as sync_record_favorite_deletion,
    record_plugin_repo_deletion as sync_record_plugin_repo_deletion,
    record_progress_deletions as sync_record_progress_deletions, sign_out_with_flush,
    sync_all_two_way_locked, sync_all_two_way_with_confirmation_locked,
};
use addons::{
    fetch_and_parse_subtitle, fetch_home_rows, fetch_manifest_with_client, fetch_meta_detail,
    fetch_streams_for_item, fetch_subtitles_for_item, looks_like_subtitle_addon, parse_srt_or_vtt,
    search_addons, CatalogRow, InstalledAddon, MediaDetail, MediaItem, StreamSource, SubtitleCue,
    SubtitleTrack,
};
use mpv_player::{
    find_bundled_mpv, poll_mpv_state, run_ipc_command, start_mpv, stop_mpv, sync_window_bounds,
    MpvStateSnapshot,
};
use plugins::{
    execute_plugin_fetch, fetch_and_validate_repo_manifest, fetch_plugin_script,
    PluginFetchResponse, PluginRepository,
};
use stability::{
    build_diagnostic_report as build_diag_text, consume_crash_recovery as consume_recovery_file,
    mark_home_stable as mark_home_stable_file, on_app_launch,
    prepare_normal_restart as prepare_restart_file, read_safe_mode, record_crash as record_crash_file,
    record_metric as record_metric_file, save_crash_recovery as save_recovery_file,
    CrashRecoverySnapshot, SafeModeState,
};
use serde_json::json;
use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};
use futures::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

static STATE_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn state_lock() -> &'static AsyncMutex<()> {
    STATE_LOCK.get_or_init(|| AsyncMutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub name: String,
    pub avatar_color_hex: u64,
    #[serde(default)]
    pub avatar_key: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub background_key: Option<String>,
    #[serde(default)]
    pub background_url: Option<String>,
    /// Salted PBKDF2-HMAC-SHA256 hash (`pbkdf2v1:...`) only; never a raw PIN.
    #[serde(default)]
    pub pin_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteItem {
    pub profile_id: String,
    pub content_id: String,
    pub title: String,
    pub media_type: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub year: Option<String>,
    #[serde(default)]
    pub rating: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchProgressItem {
    pub profile_id: String,
    pub content_id: String,
    pub title: String,
    pub media_type: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    pub position_ms: u64,
    pub duration_ms: u64,
    #[serde(default)]
    pub episode_id: Option<String>,
    #[serde(default)]
    pub episode_label: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitlePreferences {
    #[serde(default = "default_sub_lang")]
    pub preferred_lang: String, // "ar" | "en" | "off"
    #[serde(default = "default_sub_size")]
    pub size_px: u32, // 20..44
    #[serde(default = "default_sub_color")]
    pub color: String, // "#ffffff" | "#fde047" | "#67e8f9"
    #[serde(default = "default_sub_bg")]
    pub background_style: String, // "shadow" | "box" | "none"
    #[serde(default = "default_sub_bottom")]
    pub bottom_offset_px: u32, // 48..140
}

fn default_sub_lang() -> String { "ar".to_string() }
fn default_sub_size() -> u32 { 28 }
fn default_sub_color() -> String { "#ffffff".to_string() }
fn default_sub_bg() -> String { "box".to_string() }
fn default_sub_bottom() -> u32 { 72 }

impl Default for SubtitlePreferences {
    fn default() -> Self {
        Self {
            preferred_lang: default_sub_lang(),
            size_px: default_sub_size(),
            color: default_sub_color(),
            background_style: default_sub_bg(),
            bottom_offset_px: default_sub_bottom(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackPreferences {
    #[serde(default = "default_skip_sec")]
    pub skip_step_sec: u32, // 5 | 10 | 15 | 30
    #[serde(default = "default_true")]
    pub auto_play_next_episode: bool,
    #[serde(default = "default_playback_speed")]
    pub default_speed: f64,
    #[serde(default = "default_player_mode")]
    pub preferred_player: String, // "builtin" | "external"
    #[serde(default)]
    pub custom_external_player_path: String,
    #[serde(default = "default_true")]
    pub skip_intro_enabled: bool,
    #[serde(default = "default_true")]
    pub intro_db_lookup_enabled: bool,
    #[serde(default = "default_true")]
    pub skip_outro_enabled: bool,
    #[serde(default = "default_next_countdown")]
    pub next_episode_countdown_sec: u32,
    #[serde(default = "default_true")]
    pub still_watching_enabled: bool,
    #[serde(default = "default_still_watching_episodes")]
    pub still_watching_episodes: u32,
    #[serde(default = "default_true")]
    pub seek_preview_images_enabled: bool,
    #[serde(default = "default_true")]
    pub windows_media_controls: bool,
    /// Android `AudioLanguage` enum name (`ORIGINAL`, `ARABIC`, `ENGLISH`, ...).
    #[serde(default = "default_audio_language")]
    pub audio_language: String,
}

fn default_audio_language() -> String { "ORIGINAL".to_string() }

/// Normalizes any stored/synced audio language value to an exact Android `AudioLanguage`
/// enum name; unknown values fall back to `"ORIGINAL"`.
pub(crate) fn normalize_audio_language(raw: &str) -> &'static str {
    match raw.trim().to_ascii_uppercase().as_str() {
        "ARABIC" | "AR" | "ARA" => "ARABIC",
        "ENGLISH" | "EN" | "ENG" => "ENGLISH",
        "FRENCH" | "FR" | "FRE" | "FRA" => "FRENCH",
        "SPANISH" | "ES" | "SPA" => "SPANISH",
        "GERMAN" | "DE" | "GER" | "DEU" => "GERMAN",
        "TURKISH" | "TR" | "TUR" => "TURKISH",
        "JAPANESE" | "JA" | "JPN" => "JAPANESE",
        "RUSSIAN" | "RU" | "RUS" => "RUSSIAN",
        "PORTUGUESE" | "PT" | "POR" => "PORTUGUESE",
        _ => "ORIGINAL",
    }
}

fn default_skip_sec() -> u32 { 10 }
fn default_true() -> bool { true }
fn default_next_countdown() -> u32 { 10 }
fn default_still_watching_episodes() -> u32 { 3 }
fn default_playback_speed() -> f64 { 1.0 }
fn default_player_mode() -> String { "builtin".to_string() }
fn default_card_size() -> String { "standard".to_string() }

impl Default for PlaybackPreferences {
    fn default() -> Self {
        Self {
            skip_step_sec: default_skip_sec(),
            auto_play_next_episode: true,
            default_speed: 1.0,
            preferred_player: default_player_mode(),
            custom_external_player_path: String::new(),
            skip_intro_enabled: true,
            intro_db_lookup_enabled: true,
            skip_outro_enabled: true,
            next_episode_countdown_sec: default_next_countdown(),
            still_watching_enabled: true,
            still_watching_episodes: default_still_watching_episodes(),
            seek_preview_images_enabled: true,
            windows_media_controls: true,
            audio_language: default_audio_language(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionFolder {
    pub id: String,
    pub title: String,
    pub source: String, // "DISCOVER" | "CATALOG" | "LIST"
    pub source_id: String,
    #[serde(default)]
    pub discover_by: Option<String>,
    #[serde(default)]
    pub media_type: Option<String>,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub image: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeCollection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub folders: Vec<CollectionFolder>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodecStat {
    #[serde(default)]
    pub successes: u32,
    #[serde(default)]
    pub failures: u32,
    #[serde(default)]
    pub last_updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SeriesPreference {
    #[serde(default)]
    pub audio_language: Option<String>,
    #[serde(default)]
    pub audio_label: Option<String>,
    #[serde(default)]
    pub subtitle_language: Option<String>,
    #[serde(default)]
    pub subtitle_label: Option<String>,
    #[serde(default)]
    pub subtitles_disabled: Option<bool>,
    #[serde(default)]
    pub preferred_addon_id: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMemoryEntry {
    pub key: String, // "<mediaType>:<contentId>"
    pub addon_id: String,
    pub quality_badge: Option<String>,
    pub last_title: String,
    pub updated_at: u64,
}

fn default_card_shape() -> String { "portrait".to_string() }
fn default_card_corner() -> String { "rounded".to_string() }
fn default_cw_sort() -> String { "recent".to_string() }
fn default_cw_action() -> String { "open_details".to_string() }
fn default_theme() -> String { "RUBY".to_string() }
fn default_app_icon() -> String { "AMOLED".to_string() }
fn default_nav_style() -> String { "SIDEBAR_LEFT".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomePreferences {
    #[serde(default = "default_true")]
    pub show_hero_banner: bool,
    #[serde(default = "default_true")]
    pub show_continue_watching: bool,
    #[serde(default = "default_true")]
    pub show_poster_ratings: bool,
    #[serde(default = "default_true")]
    pub show_poster_labels: bool,
    #[serde(default = "default_card_size")]
    pub card_size: String, // "compact" | "standard" | "large" | "xlarge"
    #[serde(default = "default_card_shape")]
    pub card_shape: String, // "portrait" | "landscape" | "square"
    #[serde(default = "default_card_corner")]
    pub card_corner: String, // "sharp" | "rounded" | "extra_rounded"
    #[serde(default = "default_cw_sort")]
    pub continue_watching_sort: String, // "recent" | "progress_desc" | "title_az"
    #[serde(default = "default_cw_action")]
    pub continue_watching_action: String, // "open_details" | "resume_direct"
    #[serde(default)]
    pub hide_episode_spoilers: bool,
}

impl Default for HomePreferences {
    fn default() -> Self {
        Self {
            show_hero_banner: true,
            show_continue_watching: true,
            show_poster_ratings: true,
            show_poster_labels: true,
            card_size: default_card_size(),
            card_shape: default_card_shape(),
            card_corner: default_card_corner(),
            continue_watching_sort: default_cw_sort(),
            continue_watching_action: default_cw_action(),
            hide_episode_spoilers: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopState {
    pub language: String,
    pub ui_scale_percent: u32,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_app_icon")]
    pub app_icon: String,
    #[serde(default)]
    pub amoled_pure_black: bool,
    #[serde(default = "default_nav_style")]
    pub navigation_style: String, // "SIDEBAR_LEFT" | "SIDEBAR_COLLAPSED" | "TOP_BAR"
    #[serde(default)]
    pub sidebar_auto_hide: bool,
    pub active_profile_id: String,
    pub profiles: Vec<UserProfile>,
    #[serde(default)]
    pub addons: Vec<InstalledAddon>,
    #[serde(default)]
    pub hidden_catalog_keys: Vec<String>,
    #[serde(default)]
    pub home_row_order: Vec<String>,
    #[serde(default)]
    pub collections: Vec<HomeCollection>,
    #[serde(default = "default_true")]
    pub plugins_enabled: bool,
    #[serde(default)]
    pub plugin_repos: Vec<PluginRepository>,
    #[serde(default)]
    pub favorites: Vec<FavoriteItem>,
    #[serde(default)]
    pub progress: Vec<WatchProgressItem>,
    #[serde(default)]
    pub source_memory: Vec<SourceMemoryEntry>,
    #[serde(default)]
    pub last_sync_at: u64,
    #[serde(default)]
    pub subtitle_prefs: SubtitlePreferences,
    #[serde(default)]
    pub playback_prefs: PlaybackPreferences,
    #[serde(default)]
    pub home_prefs: HomePreferences,
    /// Local-only per-device codec/format memory (never synced).
    #[serde(default)]
    pub codec_memory: HashMap<String, CodecStat>,
    /// Local-only per-profile, per-series track & addon preferences (never synced).
    #[serde(default)]
    pub series_preferences: HashMap<String, SeriesPreference>,
    /// Local-only per-series / per-episode skip timings (never synced).
    #[serde(default)]
    pub series_skip_timings: HashMap<String, serde_json::Value>,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            language: "en".to_string(),
            ui_scale_percent: 100,
            theme: default_theme(),
            app_icon: default_app_icon(),
            amoled_pure_black: false,
            navigation_style: default_nav_style(),
            sidebar_auto_hide: false,
            active_profile_id: "main".to_string(),
            profiles: vec![UserProfile {
                id: "main".to_string(),
                name: "User".to_string(),
                avatar_color_hex: 0xFF4F46E5,
                avatar_key: Some("astronaut".to_string()),
                avatar_url: None,
                background_key: Some("crystal_ruby".to_string()),
                background_url: None,
                pin_code: None,
            }],
            addons: Vec::new(),
            hidden_catalog_keys: Vec::new(),
            home_row_order: Vec::new(),
            collections: Vec::new(),
            plugins_enabled: true,
            plugin_repos: Vec::new(),
            favorites: Vec::new(),
            progress: Vec::new(),
            source_memory: Vec::new(),
            last_sync_at: 0,
            subtitle_prefs: SubtitlePreferences::default(),
            playback_prefs: PlaybackPreferences::default(),
            home_prefs: HomePreferences::default(),
            codec_memory: HashMap::new(),
            series_preferences: HashMap::new(),
            series_skip_timings: HashMap::new(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopRuntimeInfo {
    pub app_version: String,
    pub platform: String,
    pub data_dir: String,
    pub sync_section: String,
    pub detected_external_player: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSyncResult {
    pub account: PublicAccountState,
    pub state: DesktopState,
    pub state_changed: bool,
    pub section_errors: Vec<String>,
}

fn state_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Quern")
}

fn state_file_path() -> PathBuf {
    state_dir().join("desktop_state.json")
}

fn http_client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(14))
        .user_agent("QuernWindows/1.12.0")
        .build()
        .expect("HTTP client")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Applies Android 1.16.x theme/background conversion to a loaded state and returns
/// conversion info when any retired theme or `crystal_*` key changed.
fn convert_loaded_theme_and_backgrounds(
    state: &mut DesktopState,
    raw_json: Option<&serde_json::Value>,
) -> Option<sync::StoredThemeConversion> {
    let stored_theme = state.theme.clone();
    let stored_profiles = state.profiles.clone();
    let accent = raw_json
        .and_then(|v| v.get("accentColor"))
        .and_then(|v| v.as_str());
    state.theme = sync::resolve_theme_preset(Some(&stored_theme), accent);
    for p in &mut state.profiles {
        p.background_key = sync::migrate_background_key(p.background_key.as_deref());
    }
    sync::detect_theme_conversion(Some(&stored_theme), &stored_profiles, state)
}

/// Runs once on startup before any user edit can be saved: converts retired theme names
/// and `crystal_*` keys, adopts matching sync hashes without uploading, then writes disk state.
fn adopt_stored_theme_conversion_on_startup() {
    let path = state_file_path();
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let raw_val = serde_json::from_str::<serde_json::Value>(&raw).ok();
    let Ok(mut parsed) = serde_json::from_str::<DesktopState>(&raw) else {
        return;
    };
    if let Some(conv) = convert_loaded_theme_and_backgrounds(&mut parsed, raw_val.as_ref()) {
        if sync::adopt_theme_conversion(&state_dir(), &conv).is_ok() {
            let _ = write_state_to_disk(&parsed);
        }
    }
}

fn read_state_from_disk() -> DesktopState {
    let path = state_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        let raw_val = serde_json::from_str::<serde_json::Value>(&raw).ok();
        if let Ok(mut parsed) = serde_json::from_str::<DesktopState>(&raw) {
            if parsed.profiles.is_empty() {
                parsed.profiles = DesktopState::default().profiles;
            }
            if !parsed.profiles.iter().any(|p| p.id == parsed.active_profile_id) {
                parsed.active_profile_id = parsed.profiles[0].id.clone();
            }
            let _ = convert_loaded_theme_and_backgrounds(&mut parsed, raw_val.as_ref());
            // Auto-migrate legacy addons saved before supports_subtitles existed
            for addon in &mut parsed.addons {
                if !addon.supports_subtitles && looks_like_subtitle_addon(addon) {
                    addon.supports_subtitles = true;
                }
            }
            // Fail closed: strip any non-hashed PIN value so a raw PIN never survives on disk
            for p in &mut parsed.profiles {
                if let Some(ref code) = p.pin_code {
                    if !pin::is_hashed(code) {
                        p.pin_code = None;
                    }
                }
            }
            return parsed;
        }
    }
    DesktopState::default()
}

fn write_state_to_disk(state: &DesktopState) -> Result<(), String> {
    let dir = state_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create config dir: {e}"))?;
    let path = state_file_path();
    let tmp = dir.join("desktop_state.json.tmp");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| format!("Failed to write temp state: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit state: {e}"))?;
    Ok(())
}

fn find_external_player() -> Option<(String, String)> {
    let candidates = [
        ("mpv", "mpv.exe"),
        ("mpv", r"C:\Program Files\mpv\mpv.exe"),
        ("mpv", r"C:\mpv\mpv.exe"),
        ("VLC", r"C:\Program Files\VideoLAN\VLC\vlc.exe"),
        ("VLC", r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe"),
        ("PotPlayer", r"C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe"),
    ];
    for (label, path) in candidates {
        if path == "mpv.exe" {
            if Command::new("where").arg("mpv").output().map(|o| o.status.success()).unwrap_or(false) {
                return Some((label.to_string(), "mpv".to_string()));
            }
        } else if PathBuf::from(path).is_file() {
            return Some((label.to_string(), path.to_string()));
        }
    }
    None
}

#[tauri::command]
fn load_desktop_state() -> DesktopState {
    read_state_from_disk()
}

/// P1: Never trust `pin_code` sent from the frontend.
/// For every profile already on disk, keep its existing valid disk hash; new profiles start with `None`.
fn preserve_disk_profile_pins(disk_state: &DesktopState, next_state: &mut DesktopState) {
    let disk_pins: HashMap<&str, String> = disk_state
        .profiles
        .iter()
        .filter_map(|p| {
            let h = p.pin_code.as_deref()?;
            if pin::is_hashed(h) {
                Some((p.id.as_str(), h.to_string()))
            } else {
                None
            }
        })
        .collect();
    for p in &mut next_state.profiles {
        p.pin_code = disk_pins.get(p.id.as_str()).cloned();
    }
}

#[tauri::command]
async fn save_desktop_state(mut state: DesktopState) -> Result<(), String> {
    let _guard = state_lock().lock().await;
    let disk = read_state_from_disk();
    preserve_disk_profile_pins(&disk, &mut state);
    let dir = state_dir();
    if load_session(&dir).is_some() {
        clear_tombstones_for_live_items(&dir, &state);
    }
    write_state_to_disk(&state)
}

#[tauri::command]
async fn profile_set_pin(
    profile_id: String,
    new_pin: String,
    current_pin: Option<String>,
) -> Result<DesktopState, String> {
    if !pin::is_valid_raw_pin(&new_pin) {
        return Err("PIN must be 4 digits".to_string());
    }
    let existing_hash = {
        let _guard = state_lock().lock().await;
        let state = read_state_from_disk();
        let profile = state
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .ok_or_else(|| "Profile not found".to_string())?;
        profile.pin_code.clone().filter(|h| pin::is_hashed(h))
    };

    if let Some(stored) = existing_hash {
        let cur = current_pin.ok_or_else(|| "Current PIN is required".to_string())?;
        let ok = tokio::task::spawn_blocking(move || pin::verify_pin(&cur, &stored))
            .await
            .map_err(|e| format!("PIN check failed: {e}"))?;
        if !ok {
            return Err("Incorrect current PIN".to_string());
        }
    }

    let new_hash = tokio::task::spawn_blocking(move || pin::hash_pin(&new_pin))
        .await
        .map_err(|e| format!("PIN hash task failed: {e}"))??;

    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    let profile = state
        .profiles
        .iter_mut()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "Profile not found".to_string())?;
    profile.pin_code = Some(new_hash);
    write_state_to_disk(&state)?;
    let dir = state_dir();
    if load_session(&dir).is_some() {
        mark_profile_pin_dirty(&dir, &profile_id);
    }
    Ok(state)
}

#[tauri::command]
async fn profile_remove_pin(
    profile_id: String,
    current_pin: String,
) -> Result<DesktopState, String> {
    let existing_hash = {
        let _guard = state_lock().lock().await;
        let state = read_state_from_disk();
        let profile = state
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .ok_or_else(|| "Profile not found".to_string())?;
        profile.pin_code.clone().filter(|h| pin::is_hashed(h))
    };

    let Some(stored) = existing_hash else {
        return Err("Profile does not have a PIN".to_string());
    };
    let ok = tokio::task::spawn_blocking(move || pin::verify_pin(&current_pin, &stored))
        .await
        .map_err(|e| format!("PIN check failed: {e}"))?;
    if !ok {
        return Err("Incorrect current PIN".to_string());
    }

    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    let profile = state
        .profiles
        .iter_mut()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "Profile not found".to_string())?;
    profile.pin_code = None;
    write_state_to_disk(&state)?;
    let dir = state_dir();
    if load_session(&dir).is_some() {
        mark_profile_pin_dirty(&dir, &profile_id);
    }
    Ok(state)
}

#[tauri::command]
async fn profile_verify_pin(profile_id: String, raw_pin: String) -> Result<bool, String> {
    let existing_hash = {
        let _guard = state_lock().lock().await;
        let state = read_state_from_disk();
        state
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .and_then(|p| p.pin_code.clone())
    };
    let Some(stored) = existing_hash else {
        return Ok(false);
    };
    tokio::task::spawn_blocking(move || pin::verify_pin(&raw_pin, &stored))
        .await
        .map_err(|e| format!("PIN check failed: {e}"))
}

#[tauri::command]
async fn record_favorite_deletion(
    profile_id: String,
    content_id: String,
    deleted_at: Option<u64>,
) -> Result<(), String> {
    let _guard = state_lock().lock().await;
    let dir = state_dir();
    if load_session(&dir).is_some() {
        let current = read_state_from_disk();
        sync_record_favorite_deletion(&dir, &current, &profile_id, &content_id, deleted_at);
    }
    Ok(())
}

#[tauri::command]
async fn record_progress_deletions(items: Vec<(String, String)>) -> Result<(), String> {
    let _guard = state_lock().lock().await;
    let dir = state_dir();
    if load_session(&dir).is_some() {
        sync_record_progress_deletions(&dir, &items);
    }
    Ok(())
}

#[tauri::command]
async fn record_plugin_repo_deletion(repo_id: String) -> Result<(), String> {
    let _guard = state_lock().lock().await;
    let dir = state_dir();
    if load_session(&dir).is_some() {
        sync_record_plugin_repo_deletion(&dir, &repo_id);
    }
    Ok(())
}

#[tauri::command]
fn get_runtime_info(app: AppHandle) -> DesktopRuntimeInfo {
    let bundled_mpv = find_bundled_mpv(Some(&app));
    DesktopRuntimeInfo {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        data_dir: state_dir().to_string_lossy().to_string(),
        sync_section: "settings_desktop".to_string(),
        detected_external_player: find_external_player()
            .map(|(label, _)| label)
            .or_else(|| bundled_mpv.map(|_| "mpv (Bundled)".to_string())),
    }
}

fn build_public_account_state(
    dir: &PathBuf,
    session: &account::StoredAccountSession,
    state: &DesktopState,
) -> PublicAccountState {
    let meta = load_sync_meta(dir);
    PublicAccountState {
        is_signed_in: true,
        email: session.email.clone(),
        user_id: session.user_id.clone(),
        last_sync_at: state.last_sync_at,
        synced_addons_count: state.addons.len(),
        synced_profiles_count: state.profiles.len(),
        needs_reauth: session.needs_reauth,
        key_mismatch: meta.key_mismatch,
        fresh_start_offer: meta.fresh_start_offer,
    }
}

#[tauri::command]
fn get_account_state() -> PublicAccountState {
    let dir = state_dir();
    let state = read_state_from_disk();
    if let Some(session) = load_session(&dir) {
        build_public_account_state(&dir, &session, &state)
    } else {
        PublicAccountState::default()
    }
}

#[tauri::command]
async fn account_sign_in(email: String, password: String) -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    let _ = sign_in_email_password(&client, &dir, email, password).await?;

    let outcome = sync_all_two_way_locked(
        SUPABASE_URL,
        &client,
        &dir,
        env!("CARGO_PKG_VERSION"),
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
    )
    .await?;

    Ok(AccountSyncResult {
        account: build_public_account_state(&dir, &outcome.session, &outcome.state),
        state: outcome.state,
        state_changed: outcome.state_changed,
        section_errors: outcome.section_errors,
    })
}

#[tauri::command]
async fn account_reauthenticate(password: String) -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    let _ = reauthenticate_same_account(&client, &dir, password).await?;

    let outcome = sync_all_two_way_locked(
        SUPABASE_URL,
        &client,
        &dir,
        env!("CARGO_PKG_VERSION"),
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
    )
    .await?;

    Ok(AccountSyncResult {
        account: build_public_account_state(&dir, &outcome.session, &outcome.state),
        state: outcome.state,
        state_changed: outcome.state_changed,
        section_errors: outcome.section_errors,
    })
}

#[tauri::command]
async fn account_confirm_start_fresh(
    generation: u64,
    revisions: std::collections::BTreeMap<String, i64>,
) -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    let outcome = sync_all_two_way_with_confirmation_locked(
        SUPABASE_URL,
        &client,
        &dir,
        env!("CARGO_PKG_VERSION"),
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
        Some(PublicFreshStartOffer {
            generation,
            revisions,
        }),
    )
    .await?;

    Ok(AccountSyncResult {
        account: build_public_account_state(&dir, &outcome.session, &outcome.state),
        state: outcome.state,
        state_changed: outcome.state_changed,
        section_errors: outcome.section_errors,
    })
}

#[tauri::command]
async fn account_sync_now() -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    let outcome = sync_all_two_way_locked(
        SUPABASE_URL,
        &client,
        &dir,
        env!("CARGO_PKG_VERSION"),
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
    )
    .await?;

    Ok(AccountSyncResult {
        account: build_public_account_state(&dir, &outcome.session, &outcome.state),
        state: outcome.state,
        state_changed: outcome.state_changed,
        section_errors: outcome.section_errors,
    })
}

#[tauri::command]
async fn account_push_pending() -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    let outcome = push_pending_sections_locked(
        SUPABASE_URL,
        &client,
        &dir,
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
    )
    .await?;

    Ok(AccountSyncResult {
        account: build_public_account_state(&dir, &outcome.session, &outcome.state),
        state: outcome.state,
        state_changed: outcome.state_changed,
        section_errors: outcome.section_errors,
    })
}

#[tauri::command]
async fn account_sign_out(force: Option<bool>) -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    sign_out_with_flush(
        &client,
        &dir,
        state_lock(),
        read_state_from_disk,
        force.unwrap_or(false),
    )
    .await?;

    // Clear local account data under STATE_LOCK (device_id stays preserved in sync_meta.json)
    let _guard = state_lock().lock().await;
    let prev = read_state_from_disk();
    let mut reset = DesktopState::default();
    reset.language = prev.language;
    write_state_to_disk(&reset)?;

    Ok(AccountSyncResult {
        account: PublicAccountState::default(),
        state: reset,
        state_changed: true,
        section_errors: Vec::new(),
    })
}

#[tauri::command]
async fn account_delete() -> Result<AccountSyncResult, String> {
    let dir = state_dir();
    let client = http_client();
    delete_account_remote(&client, &dir, state_lock()).await?;

    let _guard = state_lock().lock().await;
    let prev = read_state_from_disk();
    let mut reset = DesktopState::default();
    reset.language = prev.language;
    write_state_to_disk(&reset)?;

    Ok(AccountSyncResult {
        account: PublicAccountState::default(),
        state: reset,
        state_changed: true,
        section_errors: Vec::new(),
    })
}

#[tauri::command]
async fn install_addon_url(manifest_url: String) -> Result<DesktopState, String> {
    let client = http_client();
    let addon = fetch_manifest_with_client(&client, &manifest_url).await?;
    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    addons::upsert_installed_addon(&mut state.addons, addon);
    write_state_to_disk(&state)?;
    Ok(state)
}

#[tauri::command]
async fn refresh_all_addons() -> Result<DesktopState, String> {
    let client = http_client();
    let existing_addons = {
        let _guard = state_lock().lock().await;
        read_state_from_disk().addons
    };
    let futs = existing_addons.iter().map(|existing| {
        let c = client.clone();
        let ex = existing.clone();
        async move {
            match fetch_manifest_with_client(&c, &ex.manifest_url).await {
                Ok(mut updated) => {
                    updated.enabled = ex.enabled;
                    updated.priority = ex.priority;
                    updated
                }
                Err(_) => ex,
            }
        }
    });
    let refreshed = join_all(futs).await;
    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    state.addons = refreshed;
    write_state_to_disk(&state)?;
    Ok(state)
}

#[tauri::command]
async fn auto_refresh_addons_if_due(safe_mode_active: bool) -> Result<Option<DesktopState>, String> {
    let dir = state_dir();
    let meta_path = dir.join("manifest_refresh_meta.json");
    let last_ms: u64 = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v["lastRefreshMs"].as_u64())
        .unwrap_or(0);
    let now = now_ms();
    if !addons::should_auto_refresh_manifests(last_ms, now, safe_mode_active) {
        return Ok(None);
    }

    let existing_addons = {
        let _guard = state_lock().lock().await;
        read_state_from_disk().addons
    };
    if existing_addons.is_empty() {
        return Ok(None);
    }

    let client = http_client();
    let timeout_dur = Duration::from_secs(addons::MANIFEST_REFRESH_TIMEOUT_SECS);
    let futs = existing_addons.iter().map(|existing| {
        let c = client.clone();
        let ex = existing.clone();
        async move {
            let fetched = tokio::time::timeout(
                timeout_dur,
                fetch_manifest_with_client(&c, &ex.manifest_url),
            )
            .await;
            match fetched {
                Ok(Ok(mut updated)) => {
                    updated.enabled = ex.enabled;
                    updated.priority = ex.priority;
                    (updated, true)
                }
                _ => (ex, false),
            }
        }
    });
    let results = join_all(futs).await;
    let succeeded = results.iter().filter(|(_, ok)| *ok).count();
    let refreshed: Vec<InstalledAddon> = results.into_iter().map(|(a, _)| a).collect();

    if succeeded > 0 {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(&meta_path, json!({ "lastRefreshMs": now_ms() }).to_string());
    }

    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    // Update manifests/name/base_url in place while keeping hidden_catalog_keys and home_row_order intact
    let refreshed_by_url: HashMap<String, InstalledAddon> = refreshed
        .into_iter()
        .map(|a| (a.manifest_url.clone(), a))
        .collect();
    for addon in &mut state.addons {
        if let Some(updated) = refreshed_by_url.get(&addon.manifest_url) {
            addon.id = updated.id.clone();
            addon.name = updated.name.clone();
            addon.version = updated.version.clone();
            addon.description = updated.description.clone();
            addon.logo = updated.logo.clone();
            addon.base_url = updated.base_url.clone();
            addon.types = updated.types.clone();
            addon.supports_meta = updated.supports_meta;
            addon.supports_stream = updated.supports_stream;
            addon.supports_subtitles = updated.supports_subtitles;
            addon.catalogs = updated.catalogs.clone();
            addon.unresolved = updated.unresolved;
        }
    }
    write_state_to_disk(&state)?;
    Ok(Some(state))
}

#[tauri::command]
fn plan_home_row_keys() -> Result<Vec<String>, String> {
    let dir = state_dir();
    let state = read_state_from_disk();
    let hidden: HashSet<String> = state.hidden_catalog_keys.iter().cloned().collect();

    let mut default_keys: Vec<String> = Vec::new();
    for k in servers::planned_server_row_keys(&dir) {
        if !hidden.contains(&k) {
            default_keys.push(k);
        }
    }
    for k in tmdb::planned_home_row_keys(&dir) {
        if !hidden.contains(&k) {
            default_keys.push(k);
        }
    }
    for spec in addons::plan_addon_home_specs(&state.addons, &hidden) {
        default_keys.push(spec.row_id);
    }

    Ok(addons::apply_home_row_order_keys(
        default_keys,
        &state.home_row_order,
    ))
}

#[tauri::command]
async fn fetch_home_rows_batch(row_keys: Vec<String>) -> Result<Vec<CatalogRow>, String> {
    if row_keys.is_empty() {
        return Ok(Vec::new());
    }
    let dir = state_dir();
    let state = read_state_from_disk();
    let hidden: HashSet<String> = state.hidden_catalog_keys.iter().cloned().collect();
    let addon_specs: HashMap<String, addons::HomeCatalogSpec> =
        addons::plan_addon_home_specs(&state.addons, &hidden)
            .into_iter()
            .map(|s| (s.row_id.clone(), s))
            .collect();
    let client = http_client();

    let futs = row_keys.into_iter().map(|key| {
        let c = client.clone();
        let d = dir.clone();
        let addon_spec = addon_specs.get(&key).cloned();
        async move {
            if key.starts_with("server_") {
                servers::fetch_server_row_by_key(&d, &key).await
            } else if key.starts_with("tmdb_") {
                tmdb::fetch_home_row(&c, &d, &key).await
            } else if let Some(spec) = addon_spec {
                addons::fetch_catalog_spec_row(&c, &spec).await
            } else {
                None
            }
        }
    });

    Ok(join_all(futs).await.into_iter().flatten().collect())
}

#[tauri::command]
async fn fetch_collection_folder_items(
    source: String,
    source_id: String,
    discover_by: String,
    media_type: String,
    sort: String,
) -> Result<Vec<MediaItem>, String> {
    let dir = state_dir();
    let client = http_client();
    if source.eq_ignore_ascii_case("CATALOG") {
        let state = read_state_from_disk();
        let empty_hidden = HashSet::new();
        let specs = addons::plan_addon_home_specs(&state.addons, &empty_hidden);
        if let Some(spec) = specs.into_iter().find(|s| s.visibility_key == source_id) {
            if let Some(row) = addons::fetch_catalog_spec_row(&client, &spec).await {
                return Ok(row.items);
            }
        }
        return Ok(Vec::new());
    }
    Ok(tmdb::fetch_collection_folder_items(
        &client,
        &dir,
        &source,
        &source_id,
        &discover_by,
        &media_type,
        &sort,
    )
    .await)
}

#[tauri::command]
async fn tmdb_collection_discover_options(
    discover_by: String,
    media_type: String,
    query: String,
) -> Result<Vec<tmdb::CollectionSourceOption>, String> {
    let dir = state_dir();
    let client = http_client();
    Ok(tmdb::fetch_collection_discover_options(&client, &dir, &discover_by, &media_type, &query).await)
}

#[tauri::command]
async fn fetch_home_catalogs() -> Result<Vec<CatalogRow>, String> {
    let state = read_state_from_disk();
    let hidden: HashSet<String> = state.hidden_catalog_keys.into_iter().collect();
    let client = http_client();
    Ok(fetch_home_rows(&client, &state.addons, &hidden).await)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchSourceEntry {
    id: String,
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchSourcesList {
    addons: Vec<SearchSourceEntry>,
    servers: Vec<SearchSourceEntry>,
    has_tmdb_key: bool,
}

#[tauri::command]
fn search_list_sources() -> SearchSourcesList {
    let state = read_state_from_disk();
    let dir = state_dir();
    let addons = state
        .addons
        .into_iter()
        .filter(|a| a.enabled && !a.unresolved && a.catalogs.iter().any(|c| c.extra.iter().any(|e| e.name == "search")))
        .map(|a| SearchSourceEntry { id: a.id, name: a.name })
        .collect();
    let servers = servers::list_searchable_servers(&dir)
        .into_iter()
        .map(|(id, name)| SearchSourceEntry { id, name })
        .collect();
    let has_tmdb_key = tmdb::has_effective_key(&dir);
    SearchSourcesList {
        addons,
        servers,
        has_tmdb_key,
    }
}

#[tauri::command]
async fn search_single_addon(addon_id: String, query: String) -> Result<Vec<MediaItem>, String> {
    let state = read_state_from_disk();
    let addon = state
        .addons
        .into_iter()
        .find(|a| a.id == addon_id && a.enabled && !a.unresolved)
        .ok_or_else(|| "Addon not found".to_string())?;
    let client = http_client();
    addons::search_single_addon(&client, &addon, &query, 6).await
}

#[tauri::command]
async fn search_single_server(server_id: String, query: String) -> Result<Vec<MediaItem>, String> {
    servers::search_single_server(&state_dir(), &server_id, &query).await
}

#[tauri::command]
async fn search_tmdb_titles(query: String) -> Result<Vec<MediaItem>, String> {
    let client = http_client();
    tmdb::search_tmdb_multi(&client, &state_dir(), &query).await
}

#[tauri::command]
async fn discover_fetch_addon_page(
    addon_id: String,
    raw_type: String,
    catalog_id: String,
    genre: Option<String>,
    extra_params: HashMap<String, String>,
    skip: Option<usize>,
) -> Result<addons::CatalogPageResult, String> {
    let state = read_state_from_disk();
    let addon = state
        .addons
        .into_iter()
        .find(|a| a.id == addon_id && a.enabled && !a.unresolved)
        .ok_or_else(|| "Addon not found".to_string())?;
    let client = http_client();
    addons::fetch_discover_catalog_page(
        &client,
        &addon,
        &raw_type,
        &catalog_id,
        genre.as_deref(),
        &extra_params,
        skip,
    )
    .await
}

#[tauri::command]
async fn discover_fetch_tmdb_page(
    raw_type: String,
    original_language: String,
    genre_ids: Vec<i32>,
    year_from: Option<i32>,
    year_to: Option<i32>,
    page: u32,
) -> Result<tmdb::TmdbDiscoverPageResult, String> {
    let client = http_client();
    tmdb::fetch_discover_page(
        &client,
        &state_dir(),
        &raw_type,
        &original_language,
        &genre_ids,
        year_from,
        year_to,
        page,
    )
    .await
}

#[tauri::command]
async fn search_all_addons(query: String) -> Result<Vec<MediaItem>, String> {
    let state = read_state_from_disk();
    let client = http_client();
    let dir = state_dir();
    let (addon_items, server_items) = tokio::join!(
        search_addons(&client, &state.addons, &query),
        servers::search_all_servers(&dir, &query),
    );
    let mut combined = server_items;
    combined.extend(addon_items);
    Ok(combined)
}

#[tauri::command]
async fn get_media_detail(media_type: String, id: String) -> Result<MediaDetail, String> {
    if id.starts_with("srv:") || id.starts_with("dav:") {
        return servers::get_server_item_detail(&state_dir(), &id).await;
    }
    let state = read_state_from_disk();
    let client = http_client();
    fetch_meta_detail(&client, &state.addons, &media_type, &id).await
}

#[tauri::command]
async fn get_media_streams(media_type: String, stream_id: String) -> Result<Vec<StreamSource>, String> {
    if stream_id.starts_with("srv:") || stream_id.starts_with("dav:") {
        return Ok(servers::get_server_streams(&state_dir(), &stream_id).await);
    }
    let state = read_state_from_disk();
    let client = http_client();
    Ok(fetch_streams_for_item(&client, &state.addons, &media_type, &stream_id).await)
}

#[tauri::command]
async fn get_media_subtitles(media_type: String, stream_id: String) -> Result<Vec<SubtitleTrack>, String> {
    let state = read_state_from_disk();
    let client = http_client();
    Ok(fetch_subtitles_for_item(
        &client,
        &state.addons,
        &media_type,
        &stream_id,
        &state.subtitle_prefs.preferred_lang,
    )
    .await)
}

#[tauri::command]
async fn load_subtitle_cues(url: String) -> Result<Vec<SubtitleCue>, String> {
    let client = http_client();
    fetch_and_parse_subtitle(&client, &url).await
}

#[tauri::command]
fn parse_local_subtitle(content: String) -> Vec<SubtitleCue> {
    parse_srt_or_vtt(&content)
}

#[tauri::command]
fn mpv_is_available(app: AppHandle) -> bool {
    find_bundled_mpv(Some(&app)).is_some()
}

#[tauri::command]
async fn mpv_play(
    app: AppHandle,
    window: WebviewWindow,
    url: String,
    start_sec: f64,
    speed: f64,
    volume: f64,
) -> Result<(), String> {
    if servers::is_server_stream_ref(&url) {
        let (resolved_url, headers) =
            servers::resolve_server_stream_for_mpv(&state_dir(), &url).await?;
        start_mpv(
            &app,
            &window,
            resolved_url,
            start_sec,
            speed,
            volume,
            Some(&headers),
        )
    } else {
        start_mpv(&app, &window, url, start_sec, speed, volume, None)
    }
}

#[tauri::command]
fn mpv_stop() {
    seek_preview::cancel_all();
    stop_mpv();
}

#[tauri::command]
fn mpv_get_state() -> MpvStateSnapshot {
    poll_mpv_state()
}

#[tauri::command]
fn mpv_set_pause(paused: bool) -> Result<(), String> {
    run_ipc_command(json!(["set_property", "pause", paused])).map(|_| ())
}

#[tauri::command]
fn mpv_seek(seconds: f64, relative: bool) -> Result<(), String> {
    let mode = if relative { "relative" } else { "absolute" };
    run_ipc_command(json!(["seek", seconds, mode])).map(|_| ())
}

#[tauri::command]
fn mpv_set_volume(volume: f64, muted: bool) -> Result<(), String> {
    let _ = run_ipc_command(json!(["set_property", "volume", volume.clamp(0.0, 100.0)]));
    run_ipc_command(json!(["set_property", "mute", muted])).map(|_| ())
}

#[tauri::command]
fn mpv_set_speed(speed: f64) -> Result<(), String> {
    run_ipc_command(json!(["set_property", "speed", speed.clamp(0.25, 4.0)])).map(|_| ())
}

#[tauri::command]
fn mpv_set_audio_track(track_id: i64) -> Result<(), String> {
    run_ipc_command(json!(["set_property", "aid", track_id])).map(|_| ())
}

#[tauri::command]
fn mpv_set_sub_track(track_id: Option<i64>) -> Result<(), String> {
    match track_id {
        Some(id) => run_ipc_command(json!(["set_property", "sid", id])).map(|_| ()),
        None => run_ipc_command(json!(["set_property", "sid", "no"])).map(|_| ()),
    }
}

#[tauri::command]
fn mpv_set_sub_delay(delay_sec: f64) -> Result<(), String> {
    run_ipc_command(json!(["set_property", "sub-delay", delay_sec])).map(|_| ())
}

#[tauri::command]
async fn introdb_fetch_segments(
    imdb_id: String,
    media_type: String,
    season: Option<i32>,
    episode: Option<i32>,
    allow_sibling_borrow: Option<bool>,
) -> Option<introdb::DetectedSkipSegments> {
    introdb::fetch_segments(
        &imdb_id,
        &media_type,
        season,
        episode,
        allow_sibling_borrow.unwrap_or(true),
    )
    .await
}

#[tauri::command]
async fn seek_preview_fetch_frame(
    app: AppHandle,
    stream_key: String,
    stream_url: Option<String>,
    server_id: Option<String>,
    server_item_id: Option<String>,
    position_ms: i64,
    is_playing: bool,
    buffered_ahead_ms: i64,
    codec_hint: Option<String>,
) -> Option<seek_preview::SeekPreviewFrameResult> {
    seek_preview::fetch_preview_frame(
        app,
        state_dir(),
        stream_key,
        stream_url,
        server_id,
        server_item_id,
        position_ms,
        is_playing,
        buffered_ahead_ms,
        codec_hint,
    )
    .await
}

#[tauri::command]
fn seek_preview_cancel() {
    seek_preview::cancel_all();
}

#[tauri::command]
fn mpv_sync_bounds(window: WebviewWindow) {
    sync_window_bounds(&window);
}

#[derive(Debug, PartialEq, Eq)]
enum ExternalLaunchPlan {
    Player {
        label: String,
        bin: String,
        args: Vec<String>,
    },
    ShellOpen {
        url: String,
    },
}

fn validate_external_stream_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("Only http/https stream URLs can be launched".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Stream URL contains invalid control characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn build_external_launch_plan(
    url: &str,
    title: &str,
    start_sec: Option<u64>,
    subtitle_url: Option<&str>,
    target: Option<(String, String)>,
) -> Result<ExternalLaunchPlan, String> {
    let clean_url = validate_external_stream_url(url)?;
    let Some((label, bin)) = target else {
        return Ok(ExternalLaunchPlan::ShellOpen { url: clean_url });
    };

    let mut args = Vec::new();
    if label == "mpv" {
        args.push(format!("--force-media-title={title}"));
        args.push("--hwdec=auto-safe".to_string());
        args.push("--vo=gpu-next".to_string());
        args.push("--gpu-api=d3d11".to_string());
        if let Some(sec) = start_sec.filter(|s| *s > 3) {
            args.push(format!("--start=+{sec}"));
        }
        if let Some(sub) = subtitle_url
            .map(str::trim)
            .filter(|s| (s.starts_with("http://") || s.starts_with("https://")) && !s.chars().any(|c| c.is_control()))
        {
            args.push(format!("--sub-file={sub}"));
        }
        args.push("--".to_string());
        args.push(clean_url);
    } else if label == "VLC" {
        args.push(format!("--meta-title={title}"));
        if let Some(sec) = start_sec.filter(|s| *s > 3) {
            args.push(format!("--start-time={sec}"));
        }
        if let Some(sub) = subtitle_url
            .map(str::trim)
            .filter(|s| (s.starts_with("http://") || s.starts_with("https://")) && !s.chars().any(|c| c.is_control()))
        {
            args.push(format!("--sub-file={sub}"));
        }
        args.push("--".to_string());
        args.push(clean_url);
    } else {
        args.push(clean_url);
    }

    Ok(ExternalLaunchPlan::Player { label, bin, args })
}

#[cfg(windows)]
fn open_url_with_windows_shell(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let open_verb: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let url_wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();

    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            open_verb.as_ptr(),
            url_wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = result as isize;
    if code > 32 {
        Ok(())
    } else {
        Err(format!("Windows ShellExecuteW failed to open URL (error code {code})"))
    }
}

#[cfg(not(windows))]
fn open_url_with_windows_shell(_url: &str) -> Result<(), String> {
    Err("Windows shell launch is only supported on Windows".to_string())
}

#[tauri::command]
fn open_in_external_player(
    app: AppHandle,
    url: String,
    title: String,
    start_sec: Option<u64>,
    subtitle_url: Option<String>,
) -> Result<String, String> {
    if servers::is_server_stream_ref(&url) {
        return Err("External player is disabled for personal media server streams".to_string());
    }
    let state = read_state_from_disk();
    let custom_path = state.playback_prefs.custom_external_player_path.trim().to_string();
    let target = if !custom_path.is_empty() && PathBuf::from(&custom_path).is_file() {
        let lower = custom_path.to_lowercase();
        let label = if lower.contains("mpv") {
            "mpv"
        } else if lower.contains("vlc") {
            "VLC"
        } else {
            "Custom Player"
        };
        Some((label.to_string(), custom_path))
    } else if let Some(found) = find_external_player() {
        Some(found)
    } else if let Some(bundled) = find_bundled_mpv(Some(&app)) {
        Some(("mpv".to_string(), bundled.to_string_lossy().to_string()))
    } else {
        None
    };

    match build_external_launch_plan(&url, &title, start_sec, subtitle_url.as_deref(), target)? {
        ExternalLaunchPlan::Player { label, bin, args } => {
            Command::new(&bin)
                .args(&args)
                .spawn()
                .map_err(|e| format!("Failed to launch {label}: {e}"))?;
            Ok(label)
        }
        ExternalLaunchPlan::ShellOpen { url: clean_url } => {
            open_url_with_windows_shell(&clean_url)?;
            Ok("Windows Default".to_string())
        }
    }
}

#[tauri::command]
async fn install_plugin_repo(manifest_url: String) -> Result<DesktopState, String> {
    let mut repo = fetch_and_validate_repo_manifest(&manifest_url, now_ms()).await?;
    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    if let Some(existing) = state.plugin_repos.iter_mut().find(|r| r.id == repo.id) {
        repo.enabled = existing.enabled;
        repo.order = existing.order;
        repo.accepted_at = existing.accepted_at.or(Some(now_ms()));
        for p in &mut repo.plugins {
            if let Some(old) = existing.plugins.iter().find(|op| op.id == p.id) {
                p.enabled = old.enabled;
                p.order = old.order;
                p.consecutive_failures = old.consecutive_failures;
                p.auto_disabled = old.auto_disabled;
            }
        }
        *existing = repo;
    } else {
        repo.order = state.plugin_repos.len();
        state.plugin_repos.push(repo);
    }
    write_state_to_disk(&state)?;
    Ok(state)
}

#[tauri::command]
async fn refresh_plugin_repos() -> Result<DesktopState, String> {
    let existing_repos = {
        let _guard = state_lock().lock().await;
        read_state_from_disk().plugin_repos
    };
    let now = now_ms();
    let futs = existing_repos.iter().map(|existing| {
        let ex = existing.clone();
        async move {
            match fetch_and_validate_repo_manifest(&ex.manifest_url, now).await {
                Ok(mut updated) => {
                    updated.enabled = ex.enabled;
                    updated.order = ex.order;
                    updated.accepted_at = ex.accepted_at;
                    for p in &mut updated.plugins {
                        if let Some(old) = ex.plugins.iter().find(|op| op.id == p.id) {
                            p.enabled = old.enabled;
                            p.order = old.order;
                            p.consecutive_failures = old.consecutive_failures;
                            p.auto_disabled = old.auto_disabled;
                        }
                    }
                    updated
                }
                Err(_) => ex,
            }
        }
    });
    let refreshed = join_all(futs).await;
    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    state.plugin_repos = refreshed;
    write_state_to_disk(&state)?;
    Ok(state)
}

#[tauri::command]
async fn get_plugin_script(script_url: String, sha256: Option<String>) -> Result<String, String> {
    fetch_plugin_script(&script_url, sha256.as_deref()).await
}

#[tauri::command]
async fn plugin_fetch(
    repo_id: String,
    plugin_id: String,
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
) -> Result<PluginFetchResponse, String> {
    let state = read_state_from_disk();
    if !state.plugins_enabled {
        return Err("Plugins are disabled".to_string());
    }
    let repo = state
        .plugin_repos
        .iter()
        .find(|r| r.id == repo_id)
        .ok_or_else(|| "Unknown plugin repository".to_string())?;
    if !repo.enabled || repo.unresolved || repo.accepted_at.is_none() {
        return Err("Plugin repository is disabled or unconfirmed".to_string());
    }
    let plugin = repo
        .plugins
        .iter()
        .find(|p| p.id == plugin_id)
        .ok_or_else(|| "Unknown plugin".to_string())?;
    if !plugin.enabled || plugin.auto_disabled {
        return Err("Plugin is disabled".to_string());
    }
    execute_plugin_fetch(url, method, headers, body, plugin.hosts.clone()).await
}

#[tauri::command]
fn get_safe_mode_status() -> SafeModeState {
    read_safe_mode(&state_dir())
}

#[tauri::command]
fn mark_home_stable() -> SafeModeState {
    mark_home_stable_file(&state_dir())
}

#[tauri::command]
fn prepare_normal_restart() -> SafeModeState {
    prepare_restart_file(&state_dir())
}

#[tauri::command]
fn record_crash(
    thread_name: String,
    exception_class: String,
    message: String,
    stack_trace: String,
    in_details: bool,
) -> SafeModeState {
    record_crash_file(
        &state_dir(),
        env!("CARGO_PKG_VERSION"),
        &thread_name,
        &exception_class,
        &message,
        &stack_trace,
        in_details,
    )
}

#[tauri::command]
fn record_local_metric(event_type: String, duration_ms: Option<u64>, detail: String) {
    record_metric_file(&state_dir(), &event_type, duration_ms, &detail);
}

#[tauri::command]
fn save_crash_recovery(tab: String, detail_id: Option<String>, detail_type: Option<String>) {
    save_recovery_file(&state_dir(), &tab, detail_id, detail_type);
}

#[tauri::command]
fn consume_crash_recovery() -> CrashRecoverySnapshot {
    consume_recovery_file(&state_dir())
}

#[tauri::command]
fn build_diagnostic_report() -> String {
    let dir = state_dir();
    let state = read_state_from_disk();
    let signed_in = load_session(&dir).is_some();
    let plugins_count: usize = state.plugin_repos.iter().map(|r| r.plugins.len()).sum();
    build_diag_text(
        &dir,
        env!("CARGO_PKG_VERSION"),
        &state.theme,
        state.amoled_pure_black,
        state.ui_scale_percent,
        state.addons.len(),
        plugins_count,
        state.collections.len(),
        state.profiles.len(),
        signed_in,
        state.last_sync_at,
        &state.navigation_style,
    )
}

#[tauri::command]
fn export_state_backup() -> Result<String, String> {
    let state = read_state_from_disk();
    serde_json::to_string_pretty(&state).map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_state_backup(json: String) -> Result<DesktopState, String> {
    let raw_val = serde_json::from_str::<serde_json::Value>(&json).ok();
    if raw_val
        .as_ref()
        .and_then(|v| v.get("format"))
        .and_then(|f| f.as_str())
        == Some("quern-backup")
    {
        return Err("Open Full backup to review this file before importing.".to_string());
    }
    let mut parsed: DesktopState =
        serde_json::from_str(&json).map_err(|e| format!("Invalid backup JSON: {e}"))?;
    if parsed.profiles.is_empty() {
        parsed.profiles = DesktopState::default().profiles;
    }
    if !parsed.profiles.iter().any(|p| p.id == parsed.active_profile_id) {
        parsed.active_profile_id = parsed.profiles[0].id.clone();
    }
    let _ = convert_loaded_theme_and_backgrounds(&mut parsed, raw_val.as_ref());
    let _guard = state_lock().lock().await;
    // Strip any invalid/unhashed PIN from imported backup; keep only valid PBKDF2 hashes
    // (the user explicitly confirmed importing this backup file).
    for p in &mut parsed.profiles {
        if let Some(ref code) = p.pin_code {
            if !pin::is_hashed(code) {
                p.pin_code = None;
            }
        }
    }
    write_state_to_disk(&parsed)?;
    Ok(parsed)
}

// --- Full backup v1 (Android-compatible) ---

#[tauri::command]
fn backup_export_v1(
    include_secrets: bool,
    password: Option<String>,
) -> Result<backup::BackupExportResult, String> {
    let dir = state_dir();
    let state = read_state_from_disk();
    backup::export_quern_backup_v1(
        &dir,
        &state,
        env!("CARGO_PKG_VERSION"),
        include_secrets,
        password.as_deref(),
    )
}

#[tauri::command]
fn backup_preview(json: String) -> Result<backup::BackupPreview, String> {
    backup::preview_backup(&json)
}

#[tauri::command]
fn backup_unlock_preview(json: String, password: String) -> Result<backup::BackupPreview, String> {
    let plan = backup::unlock_quern_backup_v1(&json, &password)?;
    Ok(plan.to_preview(0))
}

#[tauri::command]
async fn backup_restore_v1(
    json: String,
    password: Option<String>,
    replace: bool,
    confirmation: String,
) -> Result<backup::BackupRestoreResult, String> {
    let dir = state_dir();
    let client = http_client();
    backup::restore_quern_backup_v1(
        &client,
        &dir,
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
        &json,
        password.as_deref(),
        replace,
        &confirmation,
    )
    .await
}

// --- Portable QUERN1: code & Stremio account import (Step 17) ---

#[tauri::command]
fn export_quern1_code() -> Result<String, String> {
    let state = read_state_from_disk();
    cloud_import::export_quern1_code(&state)
}

#[tauri::command]
async fn import_quern1_code(code: String) -> Result<cloud_import::CloudImportResult, String> {
    let client = http_client();
    cloud_import::import_quern1_code(
        &client,
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
        &code,
    )
    .await
}

#[tauri::command]
async fn import_from_stremio(
    email: String,
    password: String,
    auth_key: String,
) -> Result<cloud_import::CloudImportResult, String> {
    let client = http_client();
    cloud_import::import_from_stremio(
        &client,
        state_lock(),
        read_state_from_disk,
        write_state_to_disk,
        &email,
        &password,
        &auth_key,
    )
    .await
}

// --- TMDB (Rust-only key + DPAPI user key + Details enrichment) ---

#[tauri::command]
fn tmdb_get_status() -> tmdb::TmdbPublicStatus {
    tmdb::get_public_status(&state_dir())
}

#[tauri::command]
fn tmdb_save_user_config(api_key: String, language: String) -> Result<tmdb::TmdbPublicStatus, String> {
    let dir = state_dir();
    tmdb::save_user_tmdb_config(&dir, &api_key, &language)?;
    Ok(tmdb::get_public_status(&dir))
}

#[tauri::command]
async fn tmdb_test_connection(api_key: String) -> Result<String, String> {
    let client = http_client();
    tmdb::test_tmdb_connection(&client, &api_key).await
}

#[tauri::command]
async fn tmdb_get_detail_enrichment(
    media_type: String,
    id: String,
    language: Option<String>,
) -> tmdb::TmdbDetailEnrichment {
    let client = http_client();
    let dir = state_dir();
    tmdb::fetch_detail_enrichment(&client, &dir, &media_type, &id, language.as_deref()).await
}

// --- Trakt (PC-only DPAPI auth + Device Code + silent scrobble) ---

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http and https URLs are allowed".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL contains invalid control characters".to_string());
    }
    open_url_with_windows_shell(trimmed)
}

#[tauri::command]
async fn tmdb_get_recommendations(
    media_type: String,
    id: String,
    language: Option<String>,
) -> Vec<MediaItem> {
    let client = http_client();
    tmdb::fetch_recommendations(&client, &state_dir(), &media_type, &id, language.as_deref()).await
}

#[tauri::command]
async fn tmdb_person_titles(
    name: String,
    person_id: Option<i64>,
) -> Option<tmdb::TmdbPersonTitlesResult> {
    let client = http_client();
    tmdb::fetch_person_titles(&client, &state_dir(), &name, person_id).await
}

#[tauri::command]
async fn tmdb_get_trailer_url(media_type: String, id: String) -> Option<String> {
    let client = http_client();
    tmdb::fetch_trailer_url(&client, &state_dir(), &media_type, &id).await
}

#[tauri::command]
fn trakt_get_status() -> trakt::TraktPublicStatus {
    trakt::get_public_status(&state_dir())
}

#[tauri::command]
fn trakt_save_credentials(
    client_id: String,
    client_secret: String,
) -> Result<trakt::TraktPublicStatus, String> {
    trakt::save_client_credentials(&state_dir(), &client_id, &client_secret)
}

#[tauri::command]
async fn trakt_request_device_code(
    client_id: String,
    client_secret: String,
) -> Result<trakt::TraktDeviceCode, String> {
    let client = http_client();
    trakt::request_device_code_from(
        trakt::TRAKT_BASE_URL,
        &client,
        &state_dir(),
        &client_id,
        &client_secret,
    )
    .await
}

#[tauri::command]
async fn trakt_poll_device_token(device_code: String) -> Result<trakt::TraktPollResult, String> {
    let client = http_client();
    trakt::poll_device_token_from(trakt::TRAKT_BASE_URL, &client, &state_dir(), &device_code).await
}

#[tauri::command]
fn trakt_disconnect() -> Result<trakt::TraktPublicStatus, String> {
    trakt::disconnect_local(&state_dir())
}

#[tauri::command]
async fn trakt_scrobble(
    action: String,
    media_type: String,
    content_id: String,
    progress_percent: f32,
) {
    let client = http_client();
    trakt::scrobble_silent(
        trakt::TRAKT_BASE_URL,
        &client,
        &state_dir(),
        &action,
        &media_type,
        &content_id,
        progress_percent,
    )
    .await;
}

// --- Debrid (TorBox, Real-Debrid, AllDebrid, Premiumize — DPAPI keys in Rust only) ---

#[tauri::command]
fn debrid_connected_services() -> Vec<debrid::DebridServiceType> {
    debrid::connected_services(&state_dir())
}

#[tauri::command]
async fn debrid_status_all() -> Vec<debrid::DebridAccountStatus> {
    let dir = state_dir();
    let sync_ready = is_secrets_sync_ready(&dir);
    let mut list = debrid::status_all(&dir).await;
    for s in &mut list {
        s.sync_ready = sync_ready;
    }
    list
}

#[tauri::command]
async fn debrid_save_key(
    service: debrid::DebridServiceType,
    key: String,
) -> Result<debrid::DebridAccountStatus, String> {
    let dir = state_dir();
    let trimmed = key.trim().to_string();
    // B2: Validate over the network OUTSIDE STATE_LOCK
    let mut status = if trimmed.is_empty() {
        debrid::DebridAccountStatus::disconnected(service, None)
    } else {
        debrid::validate_key(&dir, service, &trimmed).await
    };

    // B2 & B3: Under STATE_LOCK, write debrid_keys.dpapi AND mark dirty atomically (even if signed out)
    if trimmed.is_empty() || status.connected {
        let _guard = state_lock().lock().await;
        let changed = debrid::store_validated_key(&dir, service, &trimmed)?;
        if changed {
            mark_debrid_service_dirty(&dir, service);
        }
        status.sync_ready = is_secrets_sync_ready(&dir);
    } else {
        status.sync_ready = is_secrets_sync_ready(&dir);
    }
    Ok(status)
}

#[tauri::command]
async fn debrid_remove_key(service: debrid::DebridServiceType) -> Result<(), String> {
    let dir = state_dir();
    // B2 & B3: Under STATE_LOCK, remove key AND mark dirty atomically (even if signed out)
    let _guard = state_lock().lock().await;
    let removed = debrid::remove_key(&dir, service)?;
    if removed {
        mark_debrid_service_dirty(&dir, service);
    }
    Ok(())
}

#[tauri::command]
async fn debrid_check_cached(
    hashes: Vec<String>,
) -> HashMap<String, debrid::DebridServiceType> {
    debrid::check_cached_hashes(&state_dir(), hashes).await
}

#[tauri::command]
async fn debrid_resolve(
    info_hash: String,
    file_idx: Option<usize>,
    preferred_service: Option<debrid::DebridServiceType>,
) -> Option<String> {
    debrid::resolve_info_hash(&state_dir(), &info_hash, file_idx, preferred_service).await
}

#[tauri::command]
async fn debrid_cloud_list() -> Vec<debrid::DebridCloudItem> {
    debrid::get_all_cloud_items(&state_dir()).await
}

#[tauri::command]
async fn debrid_cloud_item_url(
    service: debrid::DebridServiceType,
    id: String,
) -> Option<String> {
    debrid::get_cloud_item_url(&state_dir(), service, &id).await
}

// =========================================================================
// Personal Media Servers (Step 8: Jellyfin, Emby, Plex, WebDAV)
// =========================================================================

#[tauri::command]
fn servers_list() -> Vec<servers::PublicMediaServer> {
    let dir = state_dir();
    let sync_ready = is_secrets_sync_ready(&dir);
    servers::load_all_servers(&dir)
        .iter()
        .map(|s| servers::PublicMediaServer::from_config(s, sync_ready))
        .collect()
}

#[tauri::command]
async fn servers_test_and_save(
    input: servers::ServerInput,
) -> Result<servers::ServerTestResult, String> {
    let dir = state_dir();
    // Build candidate config outside STATE_LOCK (empty secret on edit preserves existing secret)
    let existing_list = {
        let _guard = state_lock().lock().await;
        servers::load_all_servers(&dir)
    };
    let existing = if !input.id.trim().is_empty() {
        existing_list.iter().find(|s| s.id == input.id.trim())
    } else {
        None
    };

    let id = existing
        .map(|e| e.id.clone())
        .unwrap_or_else(servers::generate_uuid_v4);
    let base_url = input.base_url.trim().trim_end_matches('/').to_string();
    let name = input.name.trim().to_string();
    let username = input.username.trim().to_string();
    let password = if input.password.is_empty() {
        existing.map(|e| e.password.clone()).unwrap_or_default()
    } else {
        input.password.clone()
    };
    let token = if input.token.trim().is_empty() {
        existing.map(|e| e.token.clone()).unwrap_or_default()
    } else {
        input.token.trim().to_string()
    };
    let user_id = existing.map(|e| e.user_id.clone()).unwrap_or_default();

    let mut candidate = servers::MediaServerConfig {
        id: id.clone(),
        name: if name.is_empty() {
            input.server_type.display_name().to_string()
        } else {
            name
        },
        server_type: input.server_type,
        base_url,
        username,
        user_id,
        password,
        token,
        enabled: input.enabled,
    };

    // Network test OUTSIDE STATE_LOCK
    let (ok, message, resolved_uid, resolved_tok) =
        servers::test_connection_config(&dir, &candidate).await;
    if !ok {
        return Ok(servers::ServerTestResult {
            success: false,
            message,
            server: None,
        });
    }
    if let Some(uid) = resolved_uid {
        candidate.user_id = uid;
    }
    if let Some(tok) = resolved_tok {
        candidate.token = tok;
    }

    // Critical section: persist servers.dpapi + mark server dirty together under STATE_LOCK
    let saved_public = {
        let _guard = state_lock().lock().await;
        let mut all = servers::load_all_servers(&dir);
        if let Some(slot) = all.iter_mut().find(|s| s.id == candidate.id) {
            *slot = candidate.clone();
        } else {
            all.push(candidate.clone());
        }
        servers::save_all_servers(&dir, &all)?;
        mark_server_dirty(&dir, &candidate.id);
        let sync_ready = is_secrets_sync_ready(&dir);
        servers::PublicMediaServer::from_config(&candidate, sync_ready)
    };

    Ok(servers::ServerTestResult {
        success: true,
        message,
        server: Some(saved_public),
    })
}

#[tauri::command]
async fn servers_set_enabled(
    id: String,
    enabled: bool,
) -> Result<Vec<servers::PublicMediaServer>, String> {
    let dir = state_dir();
    let _guard = state_lock().lock().await;
    let mut all = servers::load_all_servers(&dir);
    let mut found = false;
    for s in &mut all {
        if s.id == id {
            s.enabled = enabled;
            found = true;
            break;
        }
    }
    if found {
        servers::save_all_servers(&dir, &all)?;
        mark_server_dirty(&dir, &id);
    }
    let sync_ready = is_secrets_sync_ready(&dir);
    Ok(all
        .iter()
        .map(|s| servers::PublicMediaServer::from_config(s, sync_ready))
        .collect())
}

#[tauri::command]
async fn servers_delete(id: String) -> Result<Vec<servers::PublicMediaServer>, String> {
    let dir = state_dir();
    let _guard = state_lock().lock().await;
    let mut all = servers::load_all_servers(&dir);
    let before = all.len();
    all.retain(|s| s.id != id);
    if all.len() != before {
        servers::save_all_servers(&dir, &all)?;
        mark_server_dirty(&dir, &id);
    }
    let sync_ready = is_secrets_sync_ready(&dir);
    Ok(all
        .iter()
        .map(|s| servers::PublicMediaServer::from_config(s, sync_ready))
        .collect())
}

#[tauri::command]
async fn servers_catalog_rows() -> Result<Vec<CatalogRow>, String> {
    let state = read_state_from_disk();
    let hidden: HashSet<String> = state.hidden_catalog_keys.into_iter().collect();
    let rows = servers::fetch_all_server_catalog_rows(&state_dir()).await;
    Ok(rows.into_iter().filter(|r| !hidden.contains(&r.row_id)).collect())
}

#[tauri::command]
async fn servers_browse_webdav(
    server_id: String,
    path_url: Option<String>,
) -> Result<Vec<servers::WebDavEntry>, String> {
    servers::browse_webdav(&state_dir(), &server_id, path_url.as_deref()).await
}

/// Maps any stored/synced/legacy app icon key to one of the 8 Android `AppIconOption` values.
/// Unknown values fall back to `"AMOLED"` (Ruby crystal Q, matching Android's default).
pub(crate) fn normalize_app_icon(raw: &str) -> &'static str {
    match raw.trim().to_ascii_uppercase().as_str() {
        "SLATE_BLUE" => "SLATE_BLUE",
        "LIGHT_GRAY" => "LIGHT_GRAY",
        "AMOLED" => "AMOLED",
        "OCEAN_BLUE" => "OCEAN_BLUE",
        "AURORA_GRADIENT" => "AURORA_GRADIENT",
        "SUNSET_GRADIENT" => "SUNSET_GRADIENT",
        "EMERALD" => "EMERALD",
        "ROSE_GOLD" => "ROSE_GOLD",
        _ => "AMOLED",
    }
}

fn runtime_icon_rgba(key: &str) -> &'static [u8] {
    match normalize_app_icon(key) {
        "SLATE_BLUE" => include_bytes!("../icons/runtime/slate.rgba"),
        "LIGHT_GRAY" => include_bytes!("../icons/runtime/platinum.rgba"),
        "OCEAN_BLUE" => include_bytes!("../icons/runtime/ocean.rgba"),
        "AURORA_GRADIENT" => include_bytes!("../icons/runtime/aurora.rgba"),
        "SUNSET_GRADIENT" => include_bytes!("../icons/runtime/sunset.rgba"),
        "EMERALD" => include_bytes!("../icons/runtime/emerald.rgba"),
        "ROSE_GOLD" => include_bytes!("../icons/runtime/rosegold.rgba"),
        _ => include_bytes!("../icons/runtime/glossy.rgba"),
    }
}

fn apply_runtime_app_icon(app: &tauri::AppHandle, raw_key: &str) -> Result<String, String> {
    let key = normalize_app_icon(raw_key);
    let rgba = runtime_icon_rgba(key);
    let img = tauri::image::Image::new_owned(rgba.to_vec(), 64, 64);
    if let Some(win) = app.get_webview_window("main") {
        win.set_icon(img)
            .map_err(|e| format!("Failed setting window icon: {e}"))?;
    }
    Ok(key.to_string())
}

#[tauri::command]
fn set_window_app_icon(app: tauri::AppHandle, app_icon: String) -> Result<String, String> {
    apply_runtime_app_icon(&app, &app_icon)
}

// =========================================================================
// In-App Updater (Step 16: GitHub Releases NSIS installer, user-consent only)
// =========================================================================

#[tauri::command]
fn update_get_state() -> updater::PublicUpdateState {
    updater::get_public_state(&state_dir(), env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
fn update_set_channel(channel: updater::UpdateChannel) -> updater::PublicUpdateState {
    updater::set_channel(&state_dir(), env!("CARGO_PKG_VERSION"), channel)
}

#[tauri::command]
fn update_set_show_whats_new(enabled: bool) -> updater::PublicUpdateState {
    updater::set_show_whats_new_after_update(&state_dir(), env!("CARGO_PKG_VERSION"), enabled)
}

#[tauri::command]
async fn update_check(manual: bool) -> updater::PublicUpdateState {
    let dir = state_dir();
    let sm = read_safe_mode(&dir);
    updater::check_for_updates(&dir, env!("CARGO_PKG_VERSION"), manual, sm.safe_mode_active).await
}

#[tauri::command]
fn update_dismiss(version: String) -> updater::PublicUpdateState {
    updater::dismiss_version(&state_dir(), env!("CARGO_PKG_VERSION"), &version)
}

#[tauri::command]
fn update_download_start(app: AppHandle) -> updater::PublicUpdateState {
    updater::start_download(state_dir(), env!("CARGO_PKG_VERSION").to_string(), app)
}

#[tauri::command]
fn update_download_cancel(app: AppHandle) -> updater::PublicUpdateState {
    updater::cancel_download(&state_dir(), env!("CARGO_PKG_VERSION"), &app)
}

#[tauri::command]
fn update_install_and_exit(app: AppHandle) -> Result<(), String> {
    updater::launch_installer_and_exit(&state_dir(), env!("CARGO_PKG_VERSION"), &app)
}

#[tauri::command]
fn update_consume_post_update() -> updater::PublicUpdateState {
    updater::consume_post_update(&state_dir(), env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
fn smtc_update(app: AppHandle, payload: smtc::SmtcUpdatePayload) {
    smtc::update_smtc(&app, payload);
}

#[tauri::command]
fn smtc_clear() {
    smtc::clear_smtc();
}

// =========================================================================
// Feature 4: System Tray & Start with Windows (HKCU Run, defaults OFF)
// =========================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicTraySettings {
    close_to_tray: bool,
    keep_playing_in_tray: bool,
    start_with_windows: bool,
    tray_notice_shown: bool,
    autostart_registered: bool,
}

fn public_tray_settings(dir: &std::path::Path) -> PublicTraySettings {
    let s = tray::load_settings(dir);
    PublicTraySettings {
        close_to_tray: s.close_to_tray,
        keep_playing_in_tray: s.keep_playing_in_tray,
        start_with_windows: s.start_with_windows,
        tray_notice_shown: s.tray_notice_shown,
        autostart_registered: tray::is_autostart_registered(),
    }
}

#[tauri::command]
fn tray_get_settings() -> PublicTraySettings {
    public_tray_settings(&state_dir())
}

#[tauri::command]
fn tray_set_close_to_tray(enabled: bool) -> PublicTraySettings {
    let dir = state_dir();
    let mut s = tray::load_settings(&dir);
    s.close_to_tray = enabled;
    tray::save_settings(&dir, &s);
    public_tray_settings(&dir)
}

#[tauri::command]
fn tray_set_keep_playing_in_tray(enabled: bool) -> PublicTraySettings {
    let dir = state_dir();
    let mut s = tray::load_settings(&dir);
    s.keep_playing_in_tray = enabled;
    tray::save_settings(&dir, &s);
    public_tray_settings(&dir)
}

#[tauri::command]
fn tray_set_start_with_windows(enabled: bool) -> Result<PublicTraySettings, String> {
    let dir = state_dir();
    if read_safe_mode(&dir).safe_mode_active {
        return Err("Start with Windows cannot be changed while in Safe Mode.".to_string());
    }
    let exe_path = std::env::current_exe()
        .map_err(|e| format!("Failed resolving executable path: {e}"))?
        .to_string_lossy()
        .to_string();
    tray::set_autostart_registry(enabled, &exe_path)?;
    let mut s = tray::load_settings(&dir);
    s.start_with_windows = enabled;
    tray::save_settings(&dir, &s);
    Ok(public_tray_settings(&dir))
}

#[tauri::command]
fn tray_set_playback_state(active: bool, paused: bool) {
    tray::update_playback_state(active, paused);
}

#[tauri::command]
fn tray_update_strings(strings: tray::TrayStrings) {
    tray::update_strings(strings);
}

#[tauri::command]
fn tray_quit_app(app: AppHandle) {
    tray::quit_app_cleanly(&app, &state_dir());
}

// =========================================================================
// Feature 5: Browser Links (`quern://`, opt-in `stremio://`) & Single Instance
// =========================================================================

#[tauri::command]
fn deep_link_consume_pending() -> Vec<deep_link::DeepLinkAction> {
    deep_link::drain_pending_links()
}

#[tauri::command]
async fn deep_link_preview_addon(raw_url: String) -> Result<deep_link::AddonLinkPreview, String> {
    deep_link::preview_addon_manifest_from_link(&raw_url).await
}

#[tauri::command]
async fn deep_link_install_addon(manifest_url: String) -> Result<DesktopState, String> {
    let addon = deep_link::fetch_addon_via_public_https(&manifest_url).await?;
    let _guard = state_lock().lock().await;
    let mut state = read_state_from_disk();
    addons::upsert_installed_addon(&mut state.addons, addon);
    write_state_to_disk(&state)?;
    Ok(state)
}

#[tauri::command]
fn deep_link_get_settings() -> deep_link::PublicLinkSettings {
    deep_link::get_public_link_settings(&state_dir())
}

#[tauri::command]
fn deep_link_set_stremio_handler(
    enabled: bool,
    confirmed_replace: bool,
) -> Result<deep_link::PublicLinkSettings, String> {
    let dir = state_dir();
    let safe_mode_active = read_safe_mode(&dir).safe_mode_active;
    deep_link::set_stremio_handler(&dir, enabled, confirmed_replace, safe_mode_active)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_args: Vec<String> = std::env::args().collect();
    if !deep_link::acquire_single_instance_or_forward(&launch_args) {
        return;
    }
    if let Some(initial_link) = deep_link::extract_deep_link_arg(&launch_args) {
        deep_link::push_pending_link(deep_link::parse_incoming_deep_link(&initial_link));
    }
    let _ = on_app_launch(&state_dir());
    updater::on_app_launch(&state_dir(), env!("CARGO_PKG_VERSION"));
    adopt_stored_theme_conversion_on_startup();
    tauri::Builder::default()
        .setup(|app| {
            let dir = state_dir();
            let saved = read_state_from_disk();
            let _ = apply_runtime_app_icon(app.handle(), &saved.app_icon);
            if let Some(win) = app.get_webview_window("main") {
                window_state::restore_window_state(&win, &dir);
            }
            let tray_ready = tray::setup_tray(app.handle(), dir.clone(), &saved.language).is_ok();
            let args: Vec<String> = std::env::args().collect();
            let sm = read_safe_mode(&dir);
            tray::self_heal_autostart_if_needed(&dir, sm.safe_mode_active);
            deep_link::self_heal_protocols_on_startup(&dir, sm.safe_mode_active);
            deep_link::start_ipc_listener(app.handle().clone());
            if tray::should_hide_on_launch(&args, sm.safe_mode_active, tray_ready) {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
            }
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("quernsrv", |_ctx, request, responder| {
            let uri = request.uri().to_string();
            let dir = state_dir();
            tauri::async_runtime::spawn(async move {
                let res = servers::fetch_server_image(&dir, &uri).await;
                let resp = tauri::http::Response::builder()
                    .status(res.status)
                    .header("Content-Type", res.content_type)
                    .header("Cache-Control", "private, max-age=300")
                    .body(res.body)
                    .unwrap_or_else(|_| {
                        tauri::http::Response::builder()
                            .status(500)
                            .body(Vec::new())
                            .unwrap()
                    });
                responder.respond(resp);
            });
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Moved(_)
            | WindowEvent::Resized(_)
            | WindowEvent::Focused(_)
            | WindowEvent::ScaleFactorChanged { .. } => {
                if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                    sync_window_bounds(&wv);
                    if window.label() == "main" {
                        let flush = matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_));
                        window_state::capture_and_save(&wv, &state_dir(), flush);
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                let dir = state_dir();
                if window.label() == "main" && !tray::is_allow_close() {
                    let mut ts = tray::load_settings(&dir);
                    let decision = tray::decide_close_action(
                        ts.close_to_tray,
                        ts.keep_playing_in_tray,
                        tray::is_playback_active(),
                        ts.tray_notice_shown,
                    );
                    if let tray::CloseDecision::HideToTray {
                        stop_playback,
                        show_notice,
                    } = decision
                    {
                        api.prevent_close();
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            // Capture normal bounds BEFORE hiding so hidden state is never saved.
                            window_state::capture_and_save(&wv, &dir, true);
                            if stop_playback {
                                smtc::clear_smtc();
                                stop_mpv();
                                tray::update_playback_state(false, false);
                                use tauri::Emitter;
                                let _ = window.app_handle().emit(tray::TRAY_STOP_PLAYBACK_EVENT, ());
                            }
                            let _ = wv.hide();
                        }
                        if show_notice {
                            ts.tray_notice_shown = true;
                            tray::save_settings(&dir, &ts);
                            tray::show_first_hide_notice_async();
                        }
                        return;
                    }
                }
                if window.label() == "main" {
                    if let Some(wv) = window.app_handle().get_webview_window("main") {
                        window_state::capture_and_save(&wv, &dir, true);
                    }
                    window_state::flush_last_saved_state(&dir);
                }
                smtc::clear_smtc();
                stop_mpv();
            }
            WindowEvent::Destroyed => {
                if window.label() == "main" {
                    window_state::flush_last_saved_state(&state_dir());
                }
                smtc::clear_smtc();
                stop_mpv();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            load_desktop_state,
            save_desktop_state,
            set_window_app_icon,
            profile_set_pin,
            profile_remove_pin,
            profile_verify_pin,
            record_favorite_deletion,
            record_progress_deletions,
            record_plugin_repo_deletion,
            get_runtime_info,
            get_account_state,
            account_sign_in,
            account_reauthenticate,
            account_confirm_start_fresh,
            account_sync_now,
            account_push_pending,
            account_sign_out,
            account_delete,
            install_addon_url,
            refresh_all_addons,
            auto_refresh_addons_if_due,
            plan_home_row_keys,
            fetch_home_rows_batch,
            fetch_collection_folder_items,
            tmdb_collection_discover_options,
            fetch_home_catalogs,
            search_list_sources,
            search_single_addon,
            search_single_server,
            search_tmdb_titles,
            discover_fetch_addon_page,
            discover_fetch_tmdb_page,
            search_all_addons,
            get_media_detail,
            get_media_streams,
            get_media_subtitles,
            load_subtitle_cues,
            parse_local_subtitle,
            mpv_is_available,
            mpv_play,
            mpv_stop,
            mpv_get_state,
            mpv_set_pause,
            mpv_seek,
            mpv_set_volume,
            mpv_set_speed,
            mpv_set_audio_track,
            mpv_set_sub_track,
            mpv_set_sub_delay,
            mpv_sync_bounds,
            introdb_fetch_segments,
            seek_preview_fetch_frame,
            seek_preview_cancel,
            open_in_external_player,
            install_plugin_repo,
            refresh_plugin_repos,
            get_plugin_script,
            plugin_fetch,
            get_safe_mode_status,
            mark_home_stable,
            prepare_normal_restart,
            record_crash,
            record_local_metric,
            save_crash_recovery,
            consume_crash_recovery,
            build_diagnostic_report,
            export_state_backup,
            import_state_backup,
            backup_export_v1,
            backup_preview,
            backup_unlock_preview,
            backup_restore_v1,
            export_quern1_code,
            import_quern1_code,
            import_from_stremio,
            tmdb_get_status,
            tmdb_save_user_config,
            tmdb_test_connection,
            tmdb_get_detail_enrichment,
            tmdb_get_recommendations,
            tmdb_person_titles,
            tmdb_get_trailer_url,
            open_external_url,
            trakt_get_status,
            trakt_save_credentials,
            trakt_request_device_code,
            trakt_poll_device_token,
            trakt_disconnect,
            trakt_scrobble,
            debrid_connected_services,
            debrid_status_all,
            debrid_save_key,
            debrid_remove_key,
            debrid_check_cached,
            debrid_resolve,
            debrid_cloud_list,
            debrid_cloud_item_url,
            servers_list,
            servers_test_and_save,
            servers_set_enabled,
            servers_delete,
            servers_catalog_rows,
            servers_browse_webdav,
            update_get_state,
            update_set_channel,
            update_set_show_whats_new,
            update_check,
            update_dismiss,
            update_download_start,
            update_download_cancel,
            update_install_and_exit,
            update_consume_post_update,
            smtc_update,
            smtc_clear,
            tray_get_settings,
            tray_set_close_to_tray,
            tray_set_keep_playing_in_tray,
            tray_set_start_with_windows,
            tray_set_playback_state,
            tray_update_strings,
            tray_quit_app,
            deep_link_consume_pending,
            deep_link_preview_addon,
            deep_link_install_addon,
            deep_link_get_settings,
            deep_link_set_stremio_handler
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quern Windows");
}

#[cfg(test)]
mod external_player_tests {
    use super::*;

    #[test]
    fn url_with_ampersand_never_uses_cmd_and_stays_single_argument() {
        let injected = "https://example.com/a?x=1&calc.exe";

        // 1. Fallback path (no external player found) must use ShellOpen, never cmd.exe
        let shell_plan = build_external_launch_plan(injected, "Test", None, None, None)
            .expect("valid https url");
        assert_eq!(
            shell_plan,
            ExternalLaunchPlan::ShellOpen {
                url: injected.to_string(),
            }
        );

        // 2. mpv path passes "--" right before the URL as a single argument
        let mpv_plan = build_external_launch_plan(
            injected,
            "Test",
            Some(30),
            None,
            Some(("mpv".to_string(), r"C:\mpv\mpv.exe".to_string())),
        )
        .expect("valid mpv plan");
        match mpv_plan {
            ExternalLaunchPlan::Player { bin, args, .. } => {
                assert_ne!(bin.to_lowercase(), "cmd");
                assert_ne!(bin.to_lowercase(), "cmd.exe");
                let len = args.len();
                assert!(len >= 2);
                assert_eq!(args[len - 2], "--");
                assert_eq!(args[len - 1], injected);
            }
            _ => panic!("expected Player plan"),
        }

        // 3. VLC path passes "--" right before the URL as a single argument
        let vlc_plan = build_external_launch_plan(
            injected,
            "Test",
            Some(30),
            None,
            Some(("VLC".to_string(), r"C:\VLC\vlc.exe".to_string())),
        )
        .expect("valid vlc plan");
        match vlc_plan {
            ExternalLaunchPlan::Player { bin, args, .. } => {
                assert_ne!(bin.to_lowercase(), "cmd");
                let len = args.len();
                assert!(len >= 2);
                assert_eq!(args[len - 2], "--");
                assert_eq!(args[len - 1], injected);
            }
            _ => panic!("expected Player plan"),
        }
    }

    #[test]
    fn rejects_non_http_and_control_char_urls() {
        assert!(build_external_launch_plan("file:///C:/Windows/calc.exe", "T", None, None, None).is_err());
        assert!(build_external_launch_plan("javascript:alert(1)", "T", None, None, None).is_err());
        assert!(build_external_launch_plan("https://example.com/a\ncalc.exe", "T", None, None, None).is_err());
    }

    #[test]
    fn p1_save_desktop_state_ignores_frontend_pin_code() {
        let salt = [0x44u8; 16];
        let disk_hash = pin::hash_pin_with_salt("1357", &salt, pin::ITERATIONS).unwrap();
        let forged_hash = pin::hash_pin_with_salt("9999", &salt, pin::ITERATIONS).unwrap();

        let mut disk = DesktopState::default();
        disk.profiles[0].pin_code = Some(disk_hash.clone());

        // Case 1: frontend tries to clear PIN by sending pin_code = None
        let mut from_fe_clear = DesktopState::default();
        from_fe_clear.profiles[0].name = "Renamed".to_string();
        from_fe_clear.profiles[0].pin_code = None;
        preserve_disk_profile_pins(&disk, &mut from_fe_clear);
        assert_eq!(from_fe_clear.profiles[0].name, "Renamed");
        assert_eq!(from_fe_clear.profiles[0].pin_code.as_deref(), Some(disk_hash.as_str()));

        // Case 2: frontend sends a different hash on existing profile AND a forged hash on new profile
        let mut from_fe_forge = DesktopState::default();
        from_fe_forge.profiles[0].pin_code = Some(forged_hash.clone());
        from_fe_forge.profiles.push(UserProfile {
            id: "new_prof".to_string(),
            name: "New".to_string(),
            avatar_color_hex: 0xFF000000,
            avatar_key: None,
            avatar_url: None,
            background_key: None,
            background_url: None,
            pin_code: Some(forged_hash),
        });
        preserve_disk_profile_pins(&disk, &mut from_fe_forge);
        assert_eq!(from_fe_forge.profiles[0].pin_code.as_deref(), Some(disk_hash.as_str()));
        assert_eq!(from_fe_forge.profiles[1].pin_code, None);
    }
}
