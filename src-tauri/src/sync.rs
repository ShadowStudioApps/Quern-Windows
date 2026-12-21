use crate::account::{
    clear_session, load_session, parse_server_time_ms, refresh_access_token_at,
    PublicFreshStartOffer, StoredAccountSession, PUBLISHABLE_KEY, SUPABASE_URL,
};
use crate::addons::{fetch_manifest_with_client, InstalledAddon};
use crate::crypto::{b64url_decode, decrypt_v1, encrypt_v1, key_fingerprint};
use crate::debrid::{self, DebridServiceType};
use crate::pin;
use crate::plugins::{fetch_and_validate_repo_manifest, PluginItem, PluginRepository};
use crate::servers::{self, MediaServerConfig, MediaServerType};
use crate::tmdb;
use crate::{DesktopState, FavoriteItem, HomeCollection, UserProfile, WatchProgressItem};
use futures::future::join_all;
use rand::Rng;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

pub const TOMBSTONE_TTL_MS: u64 = 60 * 24 * 60 * 60 * 1000; // 60 days

pub const ACTIVE_SECTIONS: &[(&str, bool)] = &[
    ("addons", true),
    ("plugins", true),
    ("collections", false),
    ("settings", false),
    ("settings_desktop", false),
    ("profiles", false),
    ("secrets", true),
    ("favorites", false),
    ("progress", true),
];

pub const RETIRED_THEMES: &[&str] = &["ONYX", "SLATE", "SILVER", "SAPPHIRE"];
const KEY_ADDED_AFTER_1_14: &str = "seekPreviewImagesEnabled";

/// Maps a PC language code (`system`, `ar`, `en`, `fr`, `es`, `de`, `tr`, `ru`, `pt`) to Android `AppLanguage` enum.
pub fn pc_lang_to_android_enum(lang: &str) -> &'static str {
    match lang.trim().to_ascii_lowercase().as_str() {
        "system" | "auto" => "SYSTEM",
        "ar" | "arabic" => "ARABIC",
        "en" | "english" => "ENGLISH",
        "fr" | "french" => "FRENCH",
        "es" | "spanish" => "SPANISH",
        "de" | "german" => "GERMAN",
        "tr" | "turkish" => "TURKISH",
        "ru" | "russian" => "RUSSIAN",
        "pt" | "portuguese" => "PORTUGUESE",
        _ => "ENGLISH",
    }
}

/// Maps an Android `AppLanguage` enum name to a PC language code.
pub fn android_enum_to_pc_lang(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "SYSTEM" => Some("system"),
        "ARABIC" | "AR" => Some("ar"),
        "ENGLISH" | "EN" => Some("en"),
        "FRENCH" | "FR" => Some("fr"),
        "SPANISH" | "ES" => Some("es"),
        "GERMAN" | "DE" => Some("de"),
        "TURKISH" | "TR" => Some("tr"),
        "RUSSIAN" | "RU" => Some("ru"),
        "PORTUGUESE" | "PT" => Some("pt"),
        _ => None,
    }
}

pub fn is_known_android_theme(theme: &str) -> bool {
    matches!(
        theme.trim().to_ascii_uppercase().as_str(),
        "RUBY" | "AMETHYST" | "AURORA" | "AMBER" | "EMERALD" | "ROSE_GOLD"
    )
}

/// Exact port of Android `AppThemePreset.fromStored(theme, accent)` (v1.16.x).
pub fn from_stored_theme(theme: Option<&str>, accent: Option<&str>) -> Option<&'static str> {
    let key = theme.unwrap_or("").trim().to_ascii_uppercase();
    let current = match key.as_str() {
        "RUBY" => Some("RUBY"),
        "AMETHYST" => Some("AMETHYST"),
        "AURORA" => Some("AURORA"),
        "AMBER" => Some("AMBER"),
        "EMERALD" => Some("EMERALD"),
        "ROSE_GOLD" => Some("ROSE_GOLD"),
        _ => None,
    };
    let clean_accent = accent.unwrap_or("").trim();
    let has_explicit_accent =
        !clean_accent.is_empty() && !clean_accent.eq_ignore_ascii_case("THEME_DEFAULT");
    if let Some(c) = current {
        if (key != "AURORA" && key != "EMERALD") || !has_explicit_accent {
            return Some(c);
        }
    }
    let accent_match = match clean_accent.to_ascii_uppercase().as_str() {
        "CRIMSON" => Some("RUBY"),
        "EMERALD" => Some("EMERALD"),
        "OBSIDIAN_VIOLET" | "ICE_GRAY" => Some("AMETHYST"),
        "OCEAN_BLUE" | "CYAN" | "SLATE_BLUE" | "AURORA_MINT" => Some("AURORA"),
        "AMBER_GOLD" | "EMBER_ORANGE" => Some("AMBER"),
        _ => None,
    };
    accent_match.or(match key.as_str() {
        "ONYX" | "GLOSSY_BLACK" | "CRIMSON" => Some("RUBY"),
        "SLATE" | "LIGHT_DARK_BLUE" | "SAPPHIRE" | "OCEAN_BLUE" | "MIDNIGHT_CONSOLE"
        | "AURORA" => Some("AURORA"),
        "SILVER" | "LIGHT_GRAY" | "OBSIDIAN_VIOLET" => Some("AMETHYST"),
        "EMERALD" => Some("EMERALD"),
        "AMBER_GOLD" | "EMBER" | "SUNSET" => Some("AMBER"),
        "ROSEGOLD" => Some("ROSE_GOLD"),
        _ => None,
    })
}

pub fn resolve_theme_preset(theme: Option<&str>, accent: Option<&str>) -> String {
    from_stored_theme(theme, accent)
        .unwrap_or("RUBY")
        .to_string()
}

/// Exact port of Android `AppThemePreset.migrateBackgroundKey(key)` (v1.16.x).
pub fn migrate_background_key(key: Option<&str>) -> Option<String> {
    let raw = key?;
    let mapped = match raw {
        "crystal_onyx" => "crystal_ruby",
        "crystal_slate" => "crystal_aurora",
        "crystal_silver" => "crystal_amethyst",
        "crystal_sapphire" => "crystal_aurora",
        other => other,
    };
    Some(mapped.to_string())
}

/// What loading converted on its own: retired theme names and `crystal_*` background keys.
#[derive(Debug, Clone)]
pub struct StoredThemeConversion {
    pub converted_state: DesktopState,
    pub stored_theme: Option<String>,
    pub stored_profiles: Option<Vec<UserProfile>>,
}

/// Port of Android `ThemeConversionSync.detect(...)`.
pub fn detect_theme_conversion(
    stored_theme: Option<&str>,
    stored_profiles: &[UserProfile],
    loaded: &DesktopState,
) -> Option<StoredThemeConversion> {
    let theme = stored_theme
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|t| RETIRED_THEMES.contains(&t.as_str()) && t != &loaded.theme);
    let profiles = if stored_profiles.iter().any(|p| {
        migrate_background_key(p.background_key.as_deref()).as_deref()
            != p.background_key.as_deref()
    }) {
        Some(stored_profiles.to_vec())
    } else {
        None
    };
    if theme.is_none() && profiles.is_none() {
        return None;
    }
    Some(StoredThemeConversion {
        converted_state: loaded.clone(),
        stored_theme: theme,
        stored_profiles: profiles,
    })
}

/// Port of Android `ThemeConversionSync.settingsBefore(...)`.
pub fn theme_conversion_settings_before(converted: &Value, stored_theme: &str) -> Vec<Value> {
    let mut root = converted.as_object().cloned().unwrap_or_default();
    let values = root
        .get("values")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let mut before_values = Map::new();
    for (k, v) in values {
        if k == "theme" {
            before_values.insert(k, json!(stored_theme));
        } else {
            before_values.insert(k, v);
        }
    }
    let mut before_without_1_14 = before_values.clone();
    before_without_1_14.remove(KEY_ADDED_AFTER_1_14);

    let mut r1 = root.clone();
    r1.insert("values".into(), Value::Object(before_values));
    root.insert("values".into(), Value::Object(before_without_1_14));
    vec![Value::Object(r1), Value::Object(root)]
}

/// Port of Android `ThemeConversionSync.rebasedHash(...)`.
pub fn rebased_hash_for_conversion(
    saved_hash: &str,
    before_hashes: &[String],
    converted_hash: &str,
) -> Option<String> {
    if !saved_hash.is_empty()
        && saved_hash != converted_hash
        && before_hashes.iter().any(|b| b == saved_hash)
    {
        Some(converted_hash.to_string())
    } else {
        None
    }
}

/// Moves a section's saved hash (and `last_synced_theme` / `raw_sections`) to the converted
/// data ONLY when that saved hash matched the data before conversion. Returns the number
/// of rebased sections.
pub fn adopt_theme_conversion(
    config_dir: &PathBuf,
    conversion: &StoredThemeConversion,
) -> Result<usize, String> {
    let mut meta = load_sync_meta(config_dir);
    let mut rebased_count = 0usize;

    if let Some(ref stored_theme) = conversion.stored_theme {
        let prev_raw = meta.raw_sections.get("settings").cloned();
        let converted_payload = build_settings_payload_with_forced_theme(
            &conversion.converted_state,
            &meta,
            prev_raw.as_ref(),
            Some(&conversion.converted_state.theme),
        );
        let converted_hash = hash_json(&converted_payload);
        let before_hashes: Vec<String> =
            theme_conversion_settings_before(&converted_payload, stored_theme)
                .iter()
                .map(hash_json)
                .collect();
        let saved_hash = meta
            .hashes
            .get("settings")
            .map(|s| s.as_str())
            .unwrap_or("");
        if let Some(new_hash) =
            rebased_hash_for_conversion(saved_hash, &before_hashes, &converted_hash)
        {
            meta.hashes.insert("settings".to_string(), new_hash);
            meta.raw_sections
                .insert("settings".to_string(), converted_payload);
            if meta
                .last_synced_theme
                .as_deref()
                .map(|t| t.eq_ignore_ascii_case(stored_theme))
                .unwrap_or(false)
            {
                meta.last_synced_theme = Some(conversion.converted_state.theme.clone());
            }
            rebased_count += 1;
        }
    }

    if let Some(ref stored_profiles) = conversion.stored_profiles {
        let prev_raw = meta.raw_sections.get("profiles").cloned();
        let before_payload = build_profiles_payload_from(stored_profiles, prev_raw.as_ref());
        let converted_payload = build_profiles_payload(&conversion.converted_state, prev_raw.as_ref());
        let before_hash = hash_json(&before_payload);
        let converted_hash = hash_json(&converted_payload);
        let saved_hash = meta
            .hashes
            .get("profiles")
            .map(|s| s.as_str())
            .unwrap_or("");
        if let Some(new_hash) =
            rebased_hash_for_conversion(saved_hash, &[before_hash], &converted_hash)
        {
            meta.hashes.insert("profiles".to_string(), new_hash);
            meta.raw_sections
                .insert("profiles".to_string(), converted_payload);
            rebased_count += 1;
        }
    }

    if rebased_count > 0 {
        save_sync_meta(config_dir, &meta)?;
    }
    Ok(rebased_count)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ItemTombstone {
    pub profile_id: String,
    pub content_id: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginTombstone {
    pub repo_id: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncMeta {
    pub device_id: String,
    #[serde(default)]
    pub sync_user_id: String,
    #[serde(default)]
    pub revisions: HashMap<String, i64>,
    #[serde(default)]
    pub hashes: HashMap<String, String>,
    #[serde(default)]
    pub raw_sections: HashMap<String, Value>,
    #[serde(default)]
    pub favorite_tombstones: Vec<ItemTombstone>,
    #[serde(default)]
    pub progress_tombstones: Vec<ItemTombstone>,
    #[serde(default)]
    pub plugin_tombstones: Vec<PluginTombstone>,
    #[serde(default)]
    pub last_synced_theme: Option<String>,
    #[serde(default)]
    pub last_synced_language: Option<String>,
    /// True once an existing remote `secrets` row has been pulled and decoded successfully.
    /// P4: Windows NEVER creates a new `secrets` row and NEVER pushes until `secrets_pulled == true`.
    #[serde(default)]
    pub secrets_pulled: bool,
    /// P2: Per-profile dirty PIN changes (`profileId -> changedAtMs`).
    /// On a `secrets` pull, dirty profile IDs keep their local PIN while non-dirty profiles take remote.
    #[serde(default)]
    pub dirty_pin_profiles: HashMap<String, u64>,
    /// Step 7: Per-service dirty Debrid key changes (`TORBOX` / `REAL_DEBRID` / `ALL_DEBRID` / `PREMIUMIZE` -> changedAtMs).
    #[serde(default)]
    pub dirty_debrid_services: HashMap<String, u64>,
    /// Step 8: Per-server dirty media server changes (`serverId -> changedAtMs`).
    #[serde(default)]
    pub dirty_server_ids: HashMap<String, u64>,
    /// Batch 5 Part A: Local-only HMAC-SHA256 fingerprint of the last verified `enc_key`.
    /// Preserved across session expiry; cleared on sign-out, account deletion, or user switch.
    #[serde(default)]
    pub key_fingerprint: String,
    /// Batch 5 Part A: True when one or more encrypted server rows could not be decrypted.
    /// Blocks all encrypted pushes until `reconcile_private_rows` completes.
    #[serde(default)]
    pub key_mismatch: bool,
    /// Batch 5 Part A: True during an explicit full-restore / upgrade re-verification pass.
    #[serde(default)]
    pub restore_pending: bool,
    /// Batch 5 Part A: Active manual "Start fresh with this device" confirmation offer.
    #[serde(default)]
    pub fresh_start_offer: Option<PublicFreshStartOffer>,
}

pub fn is_encrypted_section(sec: &str) -> bool {
    ACTIVE_SECTIONS
        .iter()
        .any(|&(k, enc)| k == sec && enc)
}

/// Exact port of Android `PasswordRecovery.needsVerification`.
pub fn password_recovery_needs_verification(
    enc_key: &[u8; 32],
    previous_fp: &str,
    restoring: bool,
    key_mismatch: bool,
) -> bool {
    restoring || key_mismatch || key_fingerprint(enc_key) != previous_fp
}

/// Exact port of Android `PasswordRecovery.hasData`.
/// A device missing the server revision must have actual local data to recover automatically.
pub fn section_has_local_data(section: &str, data: &Value) -> bool {
    fn present(value: Option<&Value>) -> bool {
        match value {
            None | Some(Value::Null) => false,
            Some(Value::String(s)) => !s.trim().is_empty(),
            Some(Value::Bool(_)) | Some(Value::Number(_)) => true,
            Some(Value::Object(map)) => map.values().any(|v| present(Some(v))),
            Some(Value::Array(arr)) => !arr.is_empty(),
        }
    }
    fn has_live(data: &Value, name: &str) -> bool {
        data.get(name)
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .any(|item| item.get("deleted").and_then(|d| d.as_bool()) != Some(true))
            })
            .unwrap_or(false)
    }
    match section {
        "addons" => has_live(data, "addons"),
        "plugins" => has_live(data, "repositories"),
        "progress" => has_live(data, "items"),
        "secrets" => {
            ["debrid", "servers", "trakt", "profilePins"]
                .iter()
                .any(|k| present(data.get(*k)))
                || present(data.get("tmdb").and_then(|t| t.get("apiKey")))
        }
        _ => false,
    }
}

#[derive(Debug, Clone)]
pub struct RecoveryRemoteRow {
    pub section: String,
    pub revision: i64,
    pub encrypted: bool,
    pub payload: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReconcileOutcome {
    Complete { new_fingerprint: String },
    BlockedNewerOrUndated,
    NeedsFreshStart { offer: PublicFreshStartOffer },
}

#[derive(Debug, Clone)]
pub enum ReconcileError {
    Conflict,
    Other(String),
}

fn build_recovery_local_payload(
    section: &str,
    state: &DesktopState,
    meta: &SyncMeta,
    cur_debrid: &HashMap<DebridServiceType, String>,
    cur_servers: &[MediaServerConfig],
    user_tmdb: Option<(String, String)>,
    now: u64,
) -> Value {
    if section == "secrets" {
        let mut obj = Map::new();
        obj.insert("formatVersion".into(), json!(1));
        let mut debrid_map = Map::new();
        for (svc, key) in cur_debrid {
            if !key.trim().is_empty() {
                debrid_map.insert(svc.wire_name().to_string(), json!(key));
            }
        }
        if !debrid_map.is_empty() {
            obj.insert("debrid".into(), Value::Object(debrid_map));
        }
        if !cur_servers.is_empty() {
            let arr: Vec<Value> = cur_servers
                .iter()
                .map(|s| {
                    json!({
                        "id": s.id,
                        "name": s.name,
                        "type": s.server_type.wire_name(),
                        "baseUrl": s.base_url,
                        "username": s.username,
                        "userId": s.user_id,
                        "password": s.password,
                        "token": s.token,
                        "enabled": s.enabled,
                    })
                })
                .collect();
            obj.insert("servers".into(), Value::Array(arr));
        }
        let mut pins = Map::new();
        for p in &state.profiles {
            if let Some(ref h) = p.pin_code {
                if pin::is_hashed(h) {
                    pins.insert(p.id.clone(), json!(h));
                }
            }
        }
        if !pins.is_empty() {
            obj.insert("profilePins".into(), Value::Object(pins));
        }
        if let Some((api_key, lang)) = user_tmdb {
            if !api_key.trim().is_empty() {
                obj.insert("tmdb".into(), json!({ "apiKey": api_key, "language": lang }));
            }
        }
        return Value::Object(obj);
    }
    build_section_payload_with_secrets(section, state, meta, cur_debrid, cur_servers, now)
        .unwrap_or_else(|| json!({ "formatVersion": 1 }))
}

/// Exact port of Android `PasswordRecovery.reconcile`.
/// - Decrypts every encrypted row first; readable rows that need applying are returned for apply.
/// - Any unreadable row with `updated_at_ms == 0` OR `signed_in_at_ms == 0` OR
///   `updated_at_ms >= signed_in_at_ms` returns `BlockedNewerOrUndated` (only password entry).
/// - Proven key change (`!previous_fp.is_empty() && previous_fp != current_fp`, `!restoring`,
///   `confirmed.is_none()`) automatically recovers older unreadable rows if local has data OR
///   local synced that exact revision.
/// - Otherwise requires explicit `confirmed` matching `(session_generation, remaining revisions)`.
/// - Every replacement uses revision CAS (`last_rev = row.revision`). On conflict, returns
///   `Err(ReconcileError::Conflict)` without updating fingerprint or reusing consent.
#[allow(clippy::too_many_arguments)]
async fn reconcile_private_rows<FApply, FApplyFut, FReplace, FReplaceFut>(
    rows: &[RecoveryRemoteRow],
    enc_key: &[u8; 32],
    previous_fp: &str,
    signed_in_at_ms: u64,
    restoring: bool,
    local_rev: impl Fn(&str) -> i64,
    incomplete_addons: bool,
    session_generation: u64,
    confirmed: Option<&PublicFreshStartOffer>,
    local_copy: impl Fn(&str) -> Value,
    mut apply_readable: FApply,
    mut replace_unreadable: FReplace,
) -> Result<ReconcileOutcome, ReconcileError>
where
    FApply: FnMut(&RecoveryRemoteRow, Value) -> FApplyFut,
    FApplyFut: std::future::Future<Output = Result<(), String>>,
    FReplace: FnMut(&RecoveryRemoteRow, Value) -> FReplaceFut,
    FReplaceFut: std::future::Future<Output = Result<(), ReconcileError>>,
{
    let current_fp = key_fingerprint(enc_key);
    let mut unreadable: Vec<&RecoveryRemoteRow> = Vec::new();

    for row in rows {
        if !row.encrypted || row.revision <= 0 {
            continue;
        }
        let plain = row
            .payload
            .as_deref()
            .and_then(|p| decrypt_v1(p, enc_key));
        match plain {
            None => unreadable.push(row),
            Some(text) => {
                let parsed: Value = serde_json::from_str(&text)
                    .map_err(|e| ReconcileError::Other(format!("Invalid JSON in {}: {e}", row.section)))?;
                if restoring
                    || local_rev(&row.section) != row.revision
                    || (row.section == "addons" && incomplete_addons)
                {
                    apply_readable(row, parsed)
                        .await
                        .map_err(ReconcileError::Other)?;
                }
            }
        }
    }

    // Newer or undated unreadable rows could belong to a newer password. Never authorize a reset.
    if unreadable
        .iter()
        .any(|r| r.updated_at_ms == 0 || signed_in_at_ms == 0 || r.updated_at_ms >= signed_in_at_ms)
    {
        return Ok(ReconcileOutcome::BlockedNewerOrUndated);
    }

    let mut remaining: BTreeMap<String, i64> = unreadable
        .iter()
        .map(|r| (r.section.clone(), r.revision))
        .collect();
    let approved = confirmed
        .map(|c| c.generation == session_generation && c.revisions == remaining)
        .unwrap_or(false);
    let changed = confirmed.is_none()
        && !restoring
        && !previous_fp.is_empty()
        && previous_fp != current_fp;

    for row in unreadable {
        if !approved && !changed {
            break;
        }
        let copy = local_copy(&row.section);
        if approved
            || local_rev(&row.section) == row.revision
            || section_has_local_data(&row.section, &copy)
        {
            replace_unreadable(row, copy).await?;
            remaining.remove(&row.section);
        }
    }

    if !remaining.is_empty() {
        return Ok(ReconcileOutcome::NeedsFreshStart {
            offer: PublicFreshStartOffer {
                generation: session_generation,
                revisions: remaining,
            },
        });
    }

    Ok(ReconcileOutcome::Complete {
        new_fingerprint: current_fp,
    })
}

#[derive(Debug, Clone)]
pub struct SyncRunOutcome {
    pub session: StoredAccountSession,
    pub state: DesktopState,
    pub state_changed: bool,
    pub section_errors: Vec<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sync_meta_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("sync_meta.json")
}

pub fn generate_device_id() -> String {
    let mut rng = rand::thread_rng();
    (0..12)
        .map(|_| (b'a' + rng.gen_range(0..26)) as char)
        .collect()
}

pub fn load_sync_meta(config_dir: &PathBuf) -> SyncMeta {
    let path = sync_meta_path(config_dir);
    let mut meta: SyncMeta = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    if meta.device_id.len() != 12
        || !meta.device_id.chars().all(|c| c.is_ascii_lowercase())
    {
        meta.device_id = generate_device_id();
        let _ = save_sync_meta(config_dir, &meta);
    }
    meta
}

pub fn save_sync_meta(config_dir: &PathBuf, meta: &SyncMeta) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let path = sync_meta_path(config_dir);
    let tmp = config_dir.join("sync_meta.json.tmp");
    let json = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Resets account-tied sync tracking while preserving the stable local `device_id`.
pub fn clear_sync_meta_for_sign_out(config_dir: &PathBuf) -> SyncMeta {
    let current = load_sync_meta(config_dir);
    let fresh = SyncMeta {
        device_id: current.device_id,
        ..SyncMeta::default()
    };
    let _ = save_sync_meta(config_dir, &fresh);
    fresh
}

pub fn prune_tombstones(meta: &mut SyncMeta, now: u64) {
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);
    meta.favorite_tombstones.retain(|t| t.updated_at >= cutoff);
    meta.progress_tombstones.retain(|t| t.updated_at >= cutoff);
    meta.plugin_tombstones.retain(|t| t.updated_at >= cutoff);
}

// =========================================================================
// Explicit Deletion Tombstones (B2: never infer tombstones by diffing disk)
// =========================================================================

pub fn mark_profile_pin_dirty(config_dir: &PathBuf, profile_id: &str) {
    let mut meta = load_sync_meta(config_dir);
    meta.dirty_pin_profiles
        .insert(profile_id.to_string(), now_ms());
    let _ = save_sync_meta(config_dir, &meta);
}

pub fn mark_debrid_service_dirty(config_dir: &PathBuf, service: DebridServiceType) {
    let mut meta = load_sync_meta(config_dir);
    meta.dirty_debrid_services
        .insert(service.wire_name().to_string(), now_ms());
    let _ = save_sync_meta(config_dir, &meta);
}

pub fn mark_server_dirty(config_dir: &PathBuf, server_id: &str) {
    let mut meta = load_sync_meta(config_dir);
    meta.dirty_server_ids
        .insert(server_id.to_string(), now_ms());
    let _ = save_sync_meta(config_dir, &meta);
}

pub fn is_secrets_sync_ready(config_dir: &PathBuf) -> bool {
    let meta = load_sync_meta(config_dir);
    meta.secrets_pulled && meta.revisions.get("secrets").copied().unwrap_or(0) > 0
}

pub fn record_favorite_deletion(
    config_dir: &PathBuf,
    current_state: &DesktopState,
    profile_id: &str,
    content_id: &str,
    deleted_at: Option<u64>,
) {
    let now = now_ms();
    let del_ts = deleted_at.unwrap_or(now);
    // If the favorite is already live on disk with a newer or equal timestamp
    // (rapid remove -> re-add where save_desktop_state won the race), do not
    // record a stale tombstone that would delete the re-added item.
    if current_state
        .favorites
        .iter()
        .any(|f| f.profile_id == profile_id && f.content_id == content_id && f.updated_at >= del_ts)
    {
        return;
    }
    let mut meta = load_sync_meta(config_dir);
    meta.favorite_tombstones
        .retain(|t| !(t.profile_id == profile_id && t.content_id == content_id));
    meta.favorite_tombstones.push(ItemTombstone {
        profile_id: profile_id.to_string(),
        content_id: content_id.to_string(),
        updated_at: del_ts,
    });
    prune_tombstones(&mut meta, now);
    let _ = save_sync_meta(config_dir, &meta);
}

pub fn record_progress_deletions(config_dir: &PathBuf, items: &[(String, String)]) {
    if items.is_empty() {
        return;
    }
    let mut meta = load_sync_meta(config_dir);
    let now = now_ms();
    for (profile_id, content_id) in items {
        meta.progress_tombstones
            .retain(|t| !(t.profile_id == *profile_id && t.content_id == *content_id));
        meta.progress_tombstones.push(ItemTombstone {
            profile_id: profile_id.clone(),
            content_id: content_id.clone(),
            updated_at: now,
        });
    }
    prune_tombstones(&mut meta, now);
    let _ = save_sync_meta(config_dir, &meta);
}

pub fn record_plugin_repo_deletion(config_dir: &PathBuf, repo_id: &str) {
    let mut meta = load_sync_meta(config_dir);
    let now = now_ms();
    meta.plugin_tombstones.retain(|t| t.repo_id != repo_id);
    meta.plugin_tombstones.push(PluginTombstone {
        repo_id: repo_id.to_string(),
        updated_at: now,
    });
    prune_tombstones(&mut meta, now);
    let _ = save_sync_meta(config_dir, &meta);
}

/// Clears tombstones ONLY for items that are currently live in `state` (re-added by user).
/// Never creates new tombstones.
pub fn clear_tombstones_for_live_items(config_dir: &PathBuf, state: &DesktopState) {
    let mut meta = load_sync_meta(config_dir);
    let fav_keys: HashSet<(&str, &str)> = state
        .favorites
        .iter()
        .map(|f| (f.profile_id.as_str(), f.content_id.as_str()))
        .collect();
    let prog_keys: HashSet<(&str, &str)> = state
        .progress
        .iter()
        .map(|p| (p.profile_id.as_str(), p.content_id.as_str()))
        .collect();
    let repo_ids: HashSet<&str> = state.plugin_repos.iter().map(|r| r.id.as_str()).collect();

    let b1 = meta.favorite_tombstones.len();
    let b2 = meta.progress_tombstones.len();
    let b3 = meta.plugin_tombstones.len();

    meta.favorite_tombstones
        .retain(|t| !fav_keys.contains(&(t.profile_id.as_str(), t.content_id.as_str())));
    meta.progress_tombstones
        .retain(|t| !prog_keys.contains(&(t.profile_id.as_str(), t.content_id.as_str())));
    meta.plugin_tombstones
        .retain(|t| !repo_ids.contains(t.repo_id.as_str()));

    if meta.favorite_tombstones.len() != b1
        || meta.progress_tombstones.len() != b2
        || meta.plugin_tombstones.len() != b3
    {
        let _ = save_sync_meta(config_dir, &meta);
    }
}

pub fn hash_json(val: &Value) -> String {
    let bytes = serde_json::to_vec(val).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    format!("{:x}", hasher.finalize())
}

fn base_object(prev_raw: Option<&Value>) -> Map<String, Value> {
    prev_raw
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default()
}

/// A2: Never sync local `quernsrv://`, `http://quernsrv.localhost/`, or `quern-server://` URLs
/// into `favorites` / `progress` rows. Write `null` instead while leaving normal / Android-written URLs untouched.
fn sanitize_sync_art_url(url: Option<&str>) -> Value {
    match url.map(str::trim).filter(|s| !s.is_empty()) {
        None => Value::Null,
        Some(u) => {
            let lower = u.to_ascii_lowercase();
            if lower.starts_with("quernsrv://")
                || lower.starts_with("http://quernsrv.localhost/")
                || lower.starts_with("https://quernsrv.localhost/")
                || lower.starts_with("quern-server://")
            {
                Value::Null
            } else {
                Value::String(u.to_string())
            }
        }
    }
}

// =========================================================================
// Section Builders (preserve all unknown fields from prior server JSON)
// =========================================================================

pub fn build_addons_payload(state: &DesktopState, prev_raw: Option<&Value>) -> Value {
    let mut root = base_object(prev_raw);
    let prev_by_url: HashMap<String, Map<String, Value>> = prev_raw
        .and_then(|v| v["addons"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let obj = it.as_object()?.clone();
                    let url = obj.get("manifestUrl")?.as_str()?.to_string();
                    Some((url, obj))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut sorted_addons = state.addons.clone();
    sorted_addons.sort_by_key(|a| a.priority);

    let addons_arr: Vec<Value> = sorted_addons
        .iter()
        .enumerate()
        .map(|(idx, a)| {
            let mut obj = prev_by_url
                .get(&a.manifest_url)
                .cloned()
                .unwrap_or_default();
            obj.insert("manifestUrl".into(), json!(a.manifest_url));
            obj.insert("name".into(), json!(a.name));
            obj.insert("enabled".into(), json!(a.enabled));
            obj.insert("order".into(), json!(idx));
            Value::Object(obj)
        })
        .collect();

    root.insert("formatVersion".into(), json!(1));
    root.insert("addons".into(), Value::Array(addons_arr));
    root.insert("hiddenCatalogKeys".into(), json!(state.hidden_catalog_keys));
    root.insert("homeRowOrder".into(), json!(state.home_row_order));
    Value::Object(root)
}

pub fn build_profiles_payload_from(profiles: &[UserProfile], prev_raw: Option<&Value>) -> Value {
    let mut root = base_object(prev_raw);
    let prev_by_id: HashMap<String, Map<String, Value>> = prev_raw
        .and_then(|v| v["profiles"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let obj = it.as_object()?.clone();
                    let id = obj.get("id")?.as_str()?.to_string();
                    Some((id, obj))
                })
                .collect()
        })
        .unwrap_or_default();

    let profiles_arr: Vec<Value> = profiles
        .iter()
        .map(|p| {
            let mut obj = prev_by_id.get(&p.id).cloned().unwrap_or_default();
            obj.insert("id".into(), json!(p.id));
            obj.insert("name".into(), json!(p.name));
            obj.insert("avatarColorHex".into(), json!(p.avatar_color_hex));
            obj.insert("avatarKey".into(), json!(p.avatar_key));
            obj.insert("avatarUrl".into(), json!(p.avatar_url));
            obj.insert("backgroundKey".into(), json!(p.background_key));
            obj.insert("backgroundUrl".into(), json!(p.background_url));
            Value::Object(obj)
        })
        .collect();

    root.insert("formatVersion".into(), json!(1));
    root.insert("profiles".into(), Value::Array(profiles_arr));
    Value::Object(root)
}

pub fn build_profiles_payload(state: &DesktopState, prev_raw: Option<&Value>) -> Value {
    build_profiles_payload_from(&state.profiles, prev_raw)
}

pub fn build_favorites_payload(
    state: &DesktopState,
    meta: &SyncMeta,
    prev_raw: Option<&Value>,
    now: u64,
) -> Value {
    let mut root = base_object(prev_raw);
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);

    let prev_by_key: HashMap<(String, String), Map<String, Value>> = prev_raw
        .and_then(|v| v["items"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let obj = it.as_object()?.clone();
                    let pid = obj.get("profileId")?.as_str()?.to_string();
                    let cid = obj.get("contentId")?.as_str()?.to_string();
                    Some(((pid, cid), obj))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut by_key: HashMap<(String, String), (u64, Value)> = HashMap::new();
    for f in &state.favorites {
        let key = (f.profile_id.clone(), f.content_id.clone());
        let mut obj = prev_by_key.get(&key).cloned().unwrap_or_default();
        obj.insert("profileId".into(), json!(f.profile_id));
        obj.insert("contentId".into(), json!(f.content_id));
        obj.insert("title".into(), json!(f.title));
        obj.insert("mediaType".into(), json!(f.media_type));
        obj.insert("posterUrl".into(), sanitize_sync_art_url(f.poster_url.as_deref()));
        obj.insert("backdropUrl".into(), sanitize_sync_art_url(f.backdrop_url.as_deref()));
        obj.insert("year".into(), json!(f.year));
        obj.insert("rating".into(), json!(f.rating));
        obj.entry("origin".to_string()).or_insert_with(|| json!("ADDON"));
        obj.insert("updatedAt".into(), json!(f.updated_at));
        obj.insert("deleted".into(), json!(false));
        by_key.insert(key, (f.updated_at, Value::Object(obj)));
    }

    for t in &meta.favorite_tombstones {
        if t.updated_at < cutoff {
            continue;
        }
        let key = (t.profile_id.clone(), t.content_id.clone());
        let replace = by_key
            .get(&key)
            .map(|(live_ts, _)| *live_ts < t.updated_at)
            .unwrap_or(true);
        if replace {
            by_key.insert(
                key,
                (
                    t.updated_at,
                    json!({
                        "profileId": t.profile_id,
                        "contentId": t.content_id,
                        "updatedAt": t.updated_at,
                        "deleted": true
                    }),
                ),
            );
        }
    }

    let mut entries: Vec<((String, String), Value)> =
        by_key.into_iter().map(|(k, (_, v))| (k, v)).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    root.insert("formatVersion".into(), json!(1));
    root.insert(
        "items".into(),
        Value::Array(entries.into_iter().map(|(_, v)| v).collect()),
    );
    Value::Object(root)
}

pub fn build_progress_payload(
    state: &DesktopState,
    meta: &SyncMeta,
    prev_raw: Option<&Value>,
    now: u64,
) -> Value {
    let mut root = base_object(prev_raw);
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);

    let prev_by_key: HashMap<(String, String), Map<String, Value>> = prev_raw
        .and_then(|v| v["items"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let obj = it.as_object()?.clone();
                    let pid = obj.get("profileId")?.as_str()?.to_string();
                    let cid = obj.get("contentId")?.as_str()?.to_string();
                    Some(((pid, cid), obj))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut by_key: HashMap<(String, String), (u64, Value)> = HashMap::new();
    for p in &state.progress {
        let key = (p.profile_id.clone(), p.content_id.clone());
        let mut obj = prev_by_key.get(&key).cloned().unwrap_or_default();
        obj.remove("lastStreamUrl"); // Never sync stream URLs (may contain tokens)
        obj.insert("profileId".into(), json!(p.profile_id));
        obj.insert("contentId".into(), json!(p.content_id));
        obj.insert("title".into(), json!(p.title));
        obj.insert("mediaType".into(), json!(p.media_type));
        obj.insert("posterUrl".into(), sanitize_sync_art_url(p.poster_url.as_deref()));
        obj.insert("backdropUrl".into(), sanitize_sync_art_url(p.backdrop_url.as_deref()));
        obj.insert("positionMs".into(), json!(p.position_ms));
        obj.insert("durationMs".into(), json!(p.duration_ms));
        obj.insert("episodeId".into(), json!(p.episode_id));
        obj.insert("episodeLabel".into(), json!(p.episode_label));
        obj.insert("updatedAt".into(), json!(p.updated_at));
        obj.insert("deleted".into(), json!(false));
        by_key.insert(key, (p.updated_at, Value::Object(obj)));
    }

    for t in &meta.progress_tombstones {
        if t.updated_at < cutoff {
            continue;
        }
        let key = (t.profile_id.clone(), t.content_id.clone());
        let replace = by_key
            .get(&key)
            .map(|(live_ts, _)| *live_ts < t.updated_at)
            .unwrap_or(true);
        if replace {
            by_key.insert(
                key,
                (
                    t.updated_at,
                    json!({
                        "profileId": t.profile_id,
                        "contentId": t.content_id,
                        "updatedAt": t.updated_at,
                        "deleted": true
                    }),
                ),
            );
        }
    }

    let mut entries: Vec<((String, String), Value)> =
        by_key.into_iter().map(|(k, (_, v))| (k, v)).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    root.insert("formatVersion".into(), json!(1));
    root.insert(
        "items".into(),
        Value::Array(entries.into_iter().map(|(_, v)| v).collect()),
    );
    Value::Object(root)
}

pub fn build_collections_payload(state: &DesktopState, prev_raw: Option<&Value>) -> Value {
    let mut root = base_object(prev_raw);
    let cols = serde_json::to_value(&state.collections).unwrap_or_else(|_| json!([]));
    root.insert("version".into(), json!(1));
    root.insert("collections".into(), cols);
    Value::Object(root)
}

pub fn build_plugins_payload(
    state: &DesktopState,
    meta: &SyncMeta,
    prev_raw: Option<&Value>,
    now: u64,
) -> Value {
    let mut root = base_object(prev_raw);
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);

    let prev_by_id: HashMap<String, Map<String, Value>> = prev_raw
        .and_then(|v| v["repositories"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let obj = it.as_object()?.clone();
                    let id = obj.get("repoId")?.as_str()?.to_string();
                    Some((id, obj))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut by_id: HashMap<String, (u64, bool, Value)> = HashMap::new();
    let mut sorted_repos = state.plugin_repos.clone();
    sorted_repos.sort_by_key(|r| r.order);

    for (idx, repo) in sorted_repos.iter().enumerate() {
        let mut obj = prev_by_id.get(&repo.id).cloned().unwrap_or_default();
        obj.insert("repoId".into(), json!(repo.id));
        obj.insert("manifestUrl".into(), json!(repo.manifest_url));
        obj.insert("enabled".into(), json!(repo.enabled));
        obj.insert("order".into(), json!(idx));
        obj.insert("updatedAt".into(), json!(repo.updated_at));
        obj.insert("deleted".into(), json!(false));
        if let Some(acc) = repo.accepted_at {
            obj.insert("acceptedAt".into(), json!(acc));
        } else {
            obj.remove("acceptedAt");
        }
        let mut sorted_plugins = repo.plugins.clone();
        sorted_plugins.sort_by_key(|p| p.order);
        let plugins_arr: Vec<Value> = sorted_plugins
            .iter()
            .enumerate()
            .map(|(pidx, p)| {
                json!({
                    "pluginId": p.id,
                    "enabled": p.enabled,
                    "order": pidx
                })
            })
            .collect();
        obj.insert("plugins".into(), Value::Array(plugins_arr));
        by_id.insert(repo.id.clone(), (repo.updated_at, false, Value::Object(obj)));
    }

    for t in &meta.plugin_tombstones {
        if t.updated_at < cutoff {
            continue;
        }
        let replace = by_id
            .get(&t.repo_id)
            .map(|(live_ts, _, _)| *live_ts <= t.updated_at)
            .unwrap_or(true);
        if replace {
            by_id.insert(
                t.repo_id.clone(),
                (
                    t.updated_at,
                    true,
                    json!({
                        "repoId": t.repo_id,
                        "updatedAt": t.updated_at,
                        "deleted": true
                    }),
                ),
            );
        }
    }

    let mut entries: Vec<(String, Value)> = by_id.into_iter().map(|(k, (_, _, v))| (k, v)).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    root.insert("formatVersion".into(), json!(1));
    root.insert(
        "repositories".into(),
        Value::Array(entries.into_iter().map(|(_, v)| v).collect()),
    );
    Value::Object(root)
}

/// B4: Shared `settings` only writes `theme` or `language` when the PC user actually
/// changed that field since the last pull (or when the remote had no value yet).
/// Remote values like `SYSTEM` or `FRENCH` are preserved verbatim when only theme changes.
fn build_settings_payload_with_forced_theme(
    state: &DesktopState,
    meta: &SyncMeta,
    prev_raw: Option<&Value>,
    forced_theme: Option<&str>,
) -> Value {
    let mut root = base_object(prev_raw);
    let mut values = prev_raw
        .and_then(|v| v["values"].as_object())
        .cloned()
        .unwrap_or_default();

    if let Some(ft) = forced_theme {
        values.insert("theme".into(), json!(ft));
    } else {
        let upper_theme = state.theme.trim().to_ascii_uppercase();
        let theme_changed = meta
            .last_synced_theme
            .as_deref()
            .map(|prev| !prev.eq_ignore_ascii_case(&upper_theme))
            .unwrap_or(!values.contains_key("theme"));
        if theme_changed && is_known_android_theme(&upper_theme) {
            values.insert("theme".into(), json!(upper_theme));
        }
    }

    let lang_changed = meta
        .last_synced_language
        .as_deref()
        .map(|prev| prev != state.language.as_str())
        .unwrap_or(!values.contains_key("language"));
    if lang_changed {
        values.insert("language".into(), json!(pc_lang_to_android_enum(&state.language)));
    }

    root.insert("formatVersion".into(), json!(1));
    root.insert("values".into(), Value::Object(values));
    Value::Object(root)
}

pub fn build_settings_payload(
    state: &DesktopState,
    meta: &SyncMeta,
    prev_raw: Option<&Value>,
) -> Value {
    build_settings_payload_with_forced_theme(state, meta, prev_raw, None)
}

/// PC-only device-class settings (`settings_desktop`). Never includes `activeProfileId`,
/// and never reads or writes `settings_tv` or `settings_phone`.
pub fn build_settings_desktop_payload(state: &DesktopState, prev_raw: Option<&Value>) -> Value {
    let mut root = base_object(prev_raw);
    let mut values = prev_raw
        .and_then(|v| v["values"].as_object())
        .cloned()
        .unwrap_or_default();
    values.remove("activeProfileId");
    values.insert("uiScalePercent".into(), json!(state.ui_scale_percent));
    values.insert("appIcon".into(), json!(crate::normalize_app_icon(&state.app_icon)));
    values.insert("amoledPureBlack".into(), json!(state.amoled_pure_black));
    values.insert("amoledModeVersion".into(), json!(1));
    values.insert("navigationStyle".into(), json!(state.navigation_style));
    values.insert("sidebarAutoHide".into(), json!(state.sidebar_auto_hide));
    values.insert("pluginsEnabled".into(), json!(state.plugins_enabled));
    values.insert("subtitlePrefs".into(), json!(state.subtitle_prefs));
    let normalized_audio = crate::normalize_audio_language(&state.playback_prefs.audio_language);
    let mut playback_json = serde_json::to_value(&state.playback_prefs).unwrap_or_else(|_| json!({}));
    if let Some(obj) = playback_json.as_object_mut() {
        obj.insert("audioLanguage".into(), json!(normalized_audio));
    }
    values.insert("playbackPrefs".into(), playback_json);
    values.insert("audioLanguage".into(), json!(normalized_audio));
    values.insert(
        "seekPreviewImagesEnabled".into(),
        json!(state.playback_prefs.seek_preview_images_enabled),
    );
    values.insert("homePrefs".into(), json!(state.home_prefs));
    root.insert("formatVersion".into(), json!(1));
    root.insert("values".into(), Value::Object(values));
    Value::Object(root)
}

pub fn build_device_payload(app_version: &str, now: u64) -> Value {
    let pc_name = std::env::var("COMPUTERNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Windows PC".to_string());
    json!({
        "formatVersion": 1,
        "name": pc_name,
        "model": format!("{} ({})", std::env::consts::OS, std::env::consts::ARCH),
        "platform": "windows",
        "appVersion": app_version,
        "lastSeen": now
    })
}

/// Builds the `secrets` payload by cloning every existing remote field byte-for-byte
/// (debrid, servers, tmdb, trakt, and any unknown keys) and rewriting ONLY `profilePins`.
/// Read-only extraction of `secrets.tmdb` in Android's format (`{ apiKey, language }`).
/// Windows NEVER writes `tmdb` back to `secrets`.
pub fn extract_synced_tmdb_from_secrets(raw: &Value) -> Option<(String, String)> {
    let t = raw["tmdb"].as_object()?;
    let api_key = t.get("apiKey")?.as_str()?.trim().to_string();
    let language = t
        .get("language")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("en-US")
        .to_string();
    Some((api_key, language))
}

/// Applies `secrets.debrid` (whole map; blank or missing = removed) into DPAPI storage,
/// skipping any service currently marked dirty locally.
pub fn apply_remote_debrid_from_secrets(
    config_dir: &PathBuf,
    raw: &Value,
    dirty_debrid: &HashMap<String, u64>,
) {
    let mut keys = debrid::load_all_keys(config_dir);
    let remote_map = raw["debrid"].as_object();
    let mut changed = false;
    for svc in DebridServiceType::ALL {
        let wire = svc.wire_name();
        if dirty_debrid.contains_key(wire) {
            continue;
        }
        let remote_val = remote_map
            .and_then(|m| m.get(wire))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        match remote_val {
            Some(k) => {
                if keys.get(&svc).map(|s| s.as_str()) != Some(k) {
                    keys.insert(svc, k.to_string());
                    changed = true;
                }
            }
            None => {
                if keys.remove(&svc).is_some() {
                    changed = true;
                }
            }
        }
    }
    if changed {
        let _ = debrid::save_all_keys(config_dir, &keys);
    }
}

/// Applies `secrets.servers` (whole array by id; missing = removed) into DPAPI storage,
/// skipping any server id currently marked dirty locally.
pub fn apply_remote_servers_from_secrets(
    config_dir: &PathBuf,
    raw: &Value,
    dirty_servers: &HashMap<String, u64>,
) {
    let Some(arr) = raw.get("servers").and_then(|v| v.as_array()) else {
        return;
    };
    let mut remote_servers: Vec<MediaServerConfig> = Vec::new();
    for el in arr {
        let Some(o) = el.as_object() else { continue };
        let Some(id) = o.get("id").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(stype) = o
            .get("type")
            .and_then(|v| v.as_str())
            .and_then(MediaServerType::from_wire_name)
        else {
            continue;
        };
        remote_servers.push(MediaServerConfig {
            id: id.to_string(),
            name: o.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            server_type: stype,
            base_url: o.get("baseUrl").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            username: o.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            user_id: o.get("userId").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            password: o.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            token: o.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            enabled: o.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
        });
    }

    let local_servers = servers::load_all_servers(config_dir);
    let local_by_id: HashMap<String, MediaServerConfig> = local_servers
        .iter()
        .map(|s| (s.id.clone(), s.clone()))
        .collect();
    let remote_ids: HashSet<String> = remote_servers.iter().map(|s| s.id.clone()).collect();

    let mut merged: Vec<MediaServerConfig> = Vec::new();
    // Keep all non-dirty remote servers; for dirty IDs keep local if still present.
    for r in remote_servers {
        if dirty_servers.contains_key(&r.id) {
            if let Some(loc) = local_by_id.get(&r.id) {
                merged.push(loc.clone());
            }
        } else {
            merged.push(r);
        }
    }
    // Also keep local-only servers that are marked dirty (added locally before push).
    for loc in &local_servers {
        if !remote_ids.contains(&loc.id) && dirty_servers.contains_key(&loc.id) {
            merged.push(loc.clone());
        }
    }

    if merged != local_servers {
        let _ = servers::save_all_servers(config_dir, &merged);
    }
}

fn server_to_wire_json(s: &MediaServerConfig) -> Value {
    json!({
        "id": s.id,
        "name": s.name,
        "type": s.server_type.wire_name(),
        "baseUrl": s.base_url,
        "username": s.username,
        "userId": s.user_id,
        "password": s.password,
        "token": s.token,
        "enabled": s.enabled
    })
}

/// Builds the `secrets` payload by cloning every existing remote field byte-for-byte
/// (tmdb, trakt, unknown keys, remote `debrid`, and remote `servers`), then rewriting `profilePins`
/// and overlaying ONLY dirty Debrid services and dirty media server IDs from local storage.
pub fn build_secrets_payload_full(
    state: &DesktopState,
    prev_raw: Option<&Value>,
    debrid_keys: &HashMap<DebridServiceType, String>,
    dirty_debrid_services: &HashMap<String, u64>,
    local_servers: &[MediaServerConfig],
    dirty_server_ids: &HashMap<String, u64>,
) -> Value {
    let mut root = base_object(prev_raw);
    if !root.contains_key("formatVersion") {
        root.insert("formatVersion".into(), json!(1));
    }
    let mut pins_vec: Vec<(&str, &str)> = state
        .profiles
        .iter()
        .filter_map(|p| {
            let code = p.pin_code.as_deref()?;
            if pin::is_hashed(code) {
                Some((p.id.as_str(), code))
            } else {
                None
            }
        })
        .collect();
    pins_vec.sort_by(|a, b| a.0.cmp(b.0));

    let mut pins_obj = Map::new();
    for (pid, hash) in pins_vec {
        pins_obj.insert(pid.to_string(), Value::String(hash.to_string()));
    }
    root.insert("profilePins".into(), Value::Object(pins_obj));

    if !dirty_debrid_services.is_empty() {
        let mut debrid_obj = prev_raw
            .and_then(|v| v.get("debrid"))
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        for svc in DebridServiceType::ALL {
            let wire = svc.wire_name();
            if !dirty_debrid_services.contains_key(wire) {
                continue;
            }
            if let Some(k) = debrid_keys.get(&svc).map(|s| s.trim()).filter(|s| !s.is_empty()) {
                debrid_obj.insert(wire.to_string(), Value::String(k.to_string()));
            } else {
                debrid_obj.remove(wire);
            }
        }
        root.insert("debrid".into(), Value::Object(debrid_obj));
    }

    if !dirty_server_ids.is_empty() {
        let local_by_id: HashMap<&str, &MediaServerConfig> = local_servers
            .iter()
            .map(|s| (s.id.as_str(), s))
            .collect();
        let mut out_arr: Vec<Value> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();

        if let Some(remote_arr) = prev_raw.and_then(|v| v.get("servers")).and_then(|v| v.as_array()) {
            for el in remote_arr {
                let id_opt = el.get("id").and_then(|v| v.as_str()).map(str::trim);
                match id_opt {
                    Some(id) if dirty_server_ids.contains_key(id) => {
                        seen_ids.insert(id.to_string());
                        if let Some(loc) = local_by_id.get(id) {
                            out_arr.push(server_to_wire_json(loc));
                        }
                        // else: deleted locally -> omit
                    }
                    Some(id) => {
                        seen_ids.insert(id.to_string());
                        out_arr.push(el.clone()); // byte-for-byte untouched
                    }
                    None => {
                        out_arr.push(el.clone());
                    }
                }
            }
        }

        let mut new_dirty_ids: Vec<&String> = dirty_server_ids
            .keys()
            .filter(|id| !seen_ids.contains(id.as_str()))
            .collect();
        new_dirty_ids.sort();
        for id in new_dirty_ids {
            if let Some(loc) = local_by_id.get(id.as_str()) {
                out_arr.push(server_to_wire_json(loc));
            }
        }
        root.insert("servers".into(), Value::Array(out_arr));
    }

    Value::Object(root)
}

#[cfg(test)]
pub fn build_secrets_payload(
    state: &DesktopState,
    prev_raw: Option<&Value>,
    debrid_keys: &HashMap<DebridServiceType, String>,
    dirty_debrid_services: &HashMap<String, u64>,
) -> Value {
    build_secrets_payload_full(state, prev_raw, debrid_keys, dirty_debrid_services, &[], &HashMap::new())
}

pub fn build_section_payload_with_secrets(
    section: &str,
    state: &DesktopState,
    meta: &SyncMeta,
    debrid_keys: &HashMap<DebridServiceType, String>,
    local_servers: &[MediaServerConfig],
    now: u64,
) -> Option<Value> {
    let prev = meta.raw_sections.get(section);
    match section {
        "addons" => Some(build_addons_payload(state, prev)),
        "profiles" => Some(build_profiles_payload(state, prev)),
        "secrets" => Some(build_secrets_payload_full(
            state,
            prev,
            debrid_keys,
            &meta.dirty_debrid_services,
            local_servers,
            &meta.dirty_server_ids,
        )),
        "favorites" => Some(build_favorites_payload(state, meta, prev, now)),
        "progress" => Some(build_progress_payload(state, meta, prev, now)),
        "collections" => Some(build_collections_payload(state, prev)),
        "plugins" => Some(build_plugins_payload(state, meta, prev, now)),
        "settings" => Some(build_settings_payload(state, meta, prev)),
        "settings_desktop" => Some(build_settings_desktop_payload(state, prev)),
        _ => None,
    }
}

#[cfg(test)]
pub fn build_section_payload(
    section: &str,
    state: &DesktopState,
    meta: &SyncMeta,
    now: u64,
) -> Option<Value> {
    build_section_payload_with_secrets(section, state, meta, &HashMap::new(), &[], now)
}

// =========================================================================
// Apply / Merge Remote Section into DesktopState + SyncMeta
// =========================================================================

fn make_unresolved_addon(manifest_url: String, name: String, enabled: bool, priority: usize) -> InstalledAddon {
    InstalledAddon {
        id: format!("unresolved:{priority}"),
        name,
        version: String::new(),
        description: String::new(),
        logo: None,
        manifest_url,
        base_url: String::new(),
        enabled,
        priority,
        types: Vec::new(),
        supports_meta: false,
        supports_stream: false,
        supports_subtitles: false,
        catalogs: Vec::new(),
        unresolved: true,
    }
}

fn make_unresolved_plugin_repo(
    repo_id: String,
    manifest_url: String,
    enabled: bool,
    order: usize,
    accepted_at: Option<u64>,
    updated_at: u64,
    plugins_val: &Value,
) -> PluginRepository {
    let plugins: Vec<PluginItem> = plugins_val
        .as_array()
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, p)| {
                    let pid = p["pluginId"].as_str()?.trim().to_string();
                    Some(PluginItem {
                        id: pid.clone(),
                        name: pid,
                        version: String::new(),
                        script_url: String::new(),
                        sha256: None,
                        types: Vec::new(),
                        hosts: Vec::new(),
                        enabled: p["enabled"].as_bool().unwrap_or(true),
                        order: p["order"].as_u64().map(|o| o as usize).unwrap_or(i),
                        consecutive_failures: 0,
                        auto_disabled: false,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    PluginRepository {
        id: repo_id.clone(),
        name: repo_id,
        version: String::new(),
        description: String::new(),
        manifest_url,
        enabled,
        order,
        accepted_at,
        updated_at,
        plugins,
        unresolved: true,
    }
}

/// Pre-resolved remote section ready to be applied cleanly under `STATE_LOCK` (no network I/O under lock).
#[derive(Clone)]
pub enum ResolvedRemoteSection {
    Addons {
        raw: Value,
        addons: Option<Vec<InstalledAddon>>,
        hidden_catalog_keys: Option<Vec<String>>,
        home_row_order: Option<Vec<String>>,
    },
    Plugins {
        raw: Value,
        fetched_repos: HashMap<String, PluginRepository>,
    },
    Generic {
        section: String,
        raw: Value,
    },
}

pub async fn resolve_remote_section_io(
    client: &Client,
    section: &str,
    obj: Value,
    snapshot: &DesktopState,
) -> ResolvedRemoteSection {
    match section {
        "addons" => {
            let addons = if let Some(arr) = obj["addons"].as_array() {
                let mut specs: Vec<(String, String, bool, usize)> = arr
                    .iter()
                    .enumerate()
                    .filter_map(|(idx, item)| {
                        let murl = item["manifestUrl"].as_str()?.trim().to_string();
                        if murl.is_empty() {
                            return None;
                        }
                        let name = item["name"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or(&murl)
                            .to_string();
                        let enabled = item["enabled"].as_bool().unwrap_or(true);
                        let order = item["order"].as_u64().map(|o| o as usize).unwrap_or(idx);
                        Some((murl, name, enabled, order))
                    })
                    .collect();
                specs.sort_by_key(|(_, _, _, o)| *o);

                let existing_by_url: HashMap<String, InstalledAddon> = snapshot
                    .addons
                    .iter()
                    .map(|a| (a.manifest_url.clone(), a.clone()))
                    .collect();

                let futs = specs
                    .into_iter()
                    .enumerate()
                    .map(|(priority, (murl, name, enabled, _))| {
                        let c = client.clone();
                        let cached = existing_by_url.get(&murl).cloned();
                        async move {
                            // B1: Reuse resolved cache; retry unresolved placeholders; never drop on failure!
                            if let Some(mut ex) = cached {
                                if !ex.unresolved {
                                    ex.enabled = enabled;
                                    ex.priority = priority;
                                    return ex;
                                }
                            }
                            match fetch_manifest_with_client(&c, &murl).await {
                                Ok(mut addon) => {
                                    addon.enabled = enabled;
                                    addon.priority = priority;
                                    addon.unresolved = false;
                                    addon
                                }
                                Err(_) => make_unresolved_addon(murl, name, enabled, priority),
                            }
                        }
                    });
                Some(join_all(futs).await)
            } else {
                None
            };

            let hidden_catalog_keys = obj["hiddenCatalogKeys"].as_array().map(|hidden| {
                hidden
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            });
            let home_row_order = obj["homeRowOrder"].as_array().map(|order| {
                order
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            });
            ResolvedRemoteSection::Addons {
                raw: obj,
                addons,
                hidden_catalog_keys,
                home_row_order,
            }
        }
        "plugins" => {
            let mut fetched_repos = HashMap::new();
            if let Some(arr) = obj["repositories"].as_array() {
                let existing_by_id: HashMap<String, PluginRepository> = snapshot
                    .plugin_repos
                    .iter()
                    .map(|r| (r.id.clone(), r.clone()))
                    .collect();
                for r in arr {
                    if r["deleted"].as_bool().unwrap_or(false) {
                        continue;
                    }
                    let Some(repo_id) = r["repoId"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    let murl = r["manifestUrl"].as_str().unwrap_or_default().trim();
                    if murl.is_empty() {
                        continue;
                    }
                    let r_ts = r["updatedAt"].as_u64().unwrap_or(0);
                    if let Some(ex) = existing_by_id.get(repo_id) {
                        if !ex.unresolved {
                            fetched_repos.insert(repo_id.to_string(), ex.clone());
                            continue;
                        }
                    }
                    if let Ok(repo) = fetch_and_validate_repo_manifest(client, murl, r_ts).await {
                        fetched_repos.insert(repo_id.to_string(), repo);
                    }
                }
            }
            ResolvedRemoteSection::Plugins {
                raw: obj,
                fetched_repos,
            }
        }
        _ => ResolvedRemoteSection::Generic {
            section: section.to_string(),
            raw: obj,
        },
    }
}

pub fn apply_resolved_section_to_state(
    resolved: ResolvedRemoteSection,
    state: &mut DesktopState,
    meta: &mut SyncMeta,
    now: u64,
) {
    match resolved {
        ResolvedRemoteSection::Addons {
            raw,
            addons,
            hidden_catalog_keys,
            home_row_order,
        } => {
            meta.raw_sections.insert("addons".to_string(), raw);
            if let Some(a) = addons {
                state.addons = a;
            }
            if let Some(h) = hidden_catalog_keys {
                state.hidden_catalog_keys = h;
            }
            if let Some(o) = home_row_order {
                state.home_row_order = o;
            }
        }
        ResolvedRemoteSection::Plugins { raw, fetched_repos } => {
            meta.raw_sections.insert("plugins".to_string(), raw.clone());
            merge_plugins_resolved(&raw, &fetched_repos, state, meta, now);
        }
        ResolvedRemoteSection::Generic { section, raw } => {
            meta.raw_sections.insert(section.clone(), raw.clone());
            match section.as_str() {
                "profiles" => {
                    if let Some(arr) = raw["profiles"].as_array() {
                        let existing_pins: HashMap<String, Option<String>> = state
                            .profiles
                            .iter()
                            .map(|p| (p.id.clone(), p.pin_code.clone()))
                            .collect();
                        let parsed: Vec<UserProfile> = arr
                            .iter()
                            .filter_map(|p| {
                                let id = p["id"].as_str()?.trim().to_string();
                                let name = p["name"].as_str()?.trim().to_string();
                                if id.is_empty() || name.is_empty() {
                                    return None;
                                }
                                let kept_pin = existing_pins
                                    .get(&id)
                                    .cloned()
                                    .flatten()
                                    .filter(|h| pin::is_hashed(h));
                                Some(UserProfile {
                                    id,
                                    name,
                                    avatar_color_hex: p["avatarColorHex"].as_u64().unwrap_or(0xFF345372),
                                    avatar_key: p["avatarKey"].as_str().map(|s| s.to_string()),
                                    avatar_url: p["avatarUrl"]
                                        .as_str()
                                        .filter(|u| u.to_lowercase().starts_with("https://"))
                                        .map(|s| s.to_string()),
                                    background_key: migrate_background_key(p["backgroundKey"].as_str()),
                                    background_url: p["backgroundUrl"]
                                        .as_str()
                                        .filter(|u| u.to_lowercase().starts_with("https://"))
                                        .map(|s| s.to_string()),
                                    pin_code: kept_pin,
                                })
                            })
                            .collect();
                        if !parsed.is_empty() {
                            state.profiles = parsed;
                            if !state.profiles.iter().any(|p| p.id == state.active_profile_id) {
                                state.active_profile_id = state.profiles[0].id.clone();
                            }
                        }
                    }
                }
                "secrets" => {
                    meta.secrets_pulled = true;
                    if let Some(pins_obj) = raw["profilePins"].as_object() {
                        for profile in &mut state.profiles {
                            // P2: Preserve pending local PIN changes (set, change, or removal)
                            // for dirty profile IDs; apply remote values for non-dirty profiles.
                            if meta.dirty_pin_profiles.contains_key(&profile.id) {
                                continue;
                            }
                            match pins_obj.get(&profile.id) {
                                Some(val) => {
                                    if let Some(s) = val.as_str() {
                                        if pin::is_hashed(s) {
                                            profile.pin_code = Some(s.trim().to_string());
                                        }
                                        // Bad/unhashed value: ignore this entry (fail closed)
                                    }
                                }
                                None => {
                                    profile.pin_code = None;
                                }
                            }
                        }
                    }
                }
                "favorites" => merge_favorites_from_remote(&raw, state, meta, now),
                "progress" => merge_progress_from_remote(&raw, state, meta, now),
                "collections" => {
                    if let Some(arr) = raw["collections"].as_array() {
                        state.collections = arr
                            .iter()
                            .filter_map(|c| serde_json::from_value::<HomeCollection>(c.clone()).ok())
                            .collect();
                    }
                }
                "settings" => {
                    if let Some(resolved) = from_stored_theme(
                        raw["values"]["theme"].as_str(),
                        raw["values"]["accentColor"].as_str(),
                    ) {
                        state.theme = resolved.to_string();
                    }
                    if let Some(lang) = raw["values"]["language"].as_str() {
                        if let Some(code) = android_enum_to_pc_lang(lang) {
                            state.language = code.to_string();
                        }
                    }
                    meta.last_synced_theme = Some(state.theme.clone());
                    meta.last_synced_language = Some(state.language.clone());
                }
                "settings_desktop" => apply_settings_desktop(&raw, state),
                _ => {}
            }
        }
    }
}

pub fn merge_favorites_from_remote(
    obj: &Value,
    state: &mut DesktopState,
    meta: &mut SyncMeta,
    now: u64,
) {
    let Some(arr) = obj["items"].as_array() else {
        return;
    };
    let mut live_by_key: HashMap<(String, String), FavoriteItem> = state
        .favorites
        .iter()
        .map(|f| ((f.profile_id.clone(), f.content_id.clone()), f.clone()))
        .collect();
    let mut tomb_by_key: HashMap<(String, String), u64> = meta
        .favorite_tombstones
        .iter()
        .map(|t| ((t.profile_id.clone(), t.content_id.clone()), t.updated_at))
        .collect();

    for it in arr {
        let Some(cid) = it["contentId"].as_str() else {
            continue;
        };
        let pid = it["profileId"].as_str().unwrap_or("main").to_string();
        let key = (pid.clone(), cid.to_string());
        let r_ts = it["updatedAt"].as_u64().unwrap_or(0);
        let r_del = it["deleted"].as_bool().unwrap_or(false);

        let local_live_ts = live_by_key.get(&key).map(|f| f.updated_at);
        let local_tomb_ts = tomb_by_key.get(&key).copied();
        let local_ts = local_live_ts.into_iter().chain(local_tomb_ts).max().unwrap_or(0);

        if local_ts > r_ts {
            continue;
        }
        if r_del {
            live_by_key.remove(&key);
            tomb_by_key.insert(key, r_ts);
        } else {
            tomb_by_key.remove(&key);
            live_by_key.insert(
                key,
                FavoriteItem {
                    profile_id: pid,
                    content_id: cid.to_string(),
                    title: it["title"].as_str().unwrap_or("Untitled").to_string(),
                    media_type: it["mediaType"].as_str().unwrap_or("movie").to_string(),
                    poster_url: it["posterUrl"].as_str().map(|s| s.to_string()),
                    backdrop_url: it["backdropUrl"].as_str().map(|s| s.to_string()),
                    year: it["year"].as_str().map(|s| s.to_string()),
                    rating: it["rating"].as_str().map(|s| s.to_string()),
                    updated_at: r_ts,
                },
            );
        }
    }

    state.favorites = live_by_key.into_values().collect();
    state.favorites.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    meta.favorite_tombstones = tomb_by_key
        .into_iter()
        .map(|((profile_id, content_id), updated_at)| ItemTombstone {
            profile_id,
            content_id,
            updated_at,
        })
        .collect();
    prune_tombstones(meta, now);
}

pub fn merge_progress_from_remote(
    obj: &Value,
    state: &mut DesktopState,
    meta: &mut SyncMeta,
    now: u64,
) {
    let Some(arr) = obj["items"].as_array() else {
        return;
    };
    let mut live_by_key: HashMap<(String, String), WatchProgressItem> = state
        .progress
        .iter()
        .map(|p| ((p.profile_id.clone(), p.content_id.clone()), p.clone()))
        .collect();
    let mut tomb_by_key: HashMap<(String, String), u64> = meta
        .progress_tombstones
        .iter()
        .map(|t| ((t.profile_id.clone(), t.content_id.clone()), t.updated_at))
        .collect();

    for it in arr {
        let Some(cid) = it["contentId"].as_str() else {
            continue;
        };
        let pid = it["profileId"].as_str().unwrap_or("main").to_string();
        let key = (pid.clone(), cid.to_string());
        let r_ts = it["updatedAt"].as_u64().unwrap_or(0);
        let r_del = it["deleted"].as_bool().unwrap_or(false);

        let local_live_ts = live_by_key.get(&key).map(|p| p.updated_at);
        let local_tomb_ts = tomb_by_key.get(&key).copied();
        let local_ts = local_live_ts.into_iter().chain(local_tomb_ts).max().unwrap_or(0);

        if local_ts > r_ts {
            continue;
        }
        if r_del {
            live_by_key.remove(&key);
            tomb_by_key.insert(key, r_ts);
        } else {
            tomb_by_key.remove(&key);
            live_by_key.insert(
                key,
                WatchProgressItem {
                    profile_id: pid,
                    content_id: cid.to_string(),
                    title: it["title"].as_str().unwrap_or("Untitled").to_string(),
                    media_type: it["mediaType"].as_str().unwrap_or("movie").to_string(),
                    poster_url: it["posterUrl"].as_str().map(|s| s.to_string()),
                    backdrop_url: it["backdropUrl"].as_str().map(|s| s.to_string()),
                    position_ms: it["positionMs"].as_u64().unwrap_or(0),
                    duration_ms: it["durationMs"].as_u64().unwrap_or(0),
                    episode_id: it["episodeId"].as_str().map(|s| s.to_string()),
                    episode_label: it["episodeLabel"].as_str().map(|s| s.to_string()),
                    updated_at: r_ts,
                },
            );
        }
    }

    state.progress = live_by_key.into_values().collect();
    state.progress.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    meta.progress_tombstones = tomb_by_key
        .into_iter()
        .map(|((profile_id, content_id), updated_at)| ItemTombstone {
            profile_id,
            content_id,
            updated_at,
        })
        .collect();
    prune_tombstones(meta, now);
}

fn merge_plugins_resolved(
    obj: &Value,
    fetched_repos: &HashMap<String, PluginRepository>,
    state: &mut DesktopState,
    meta: &mut SyncMeta,
    now: u64,
) {
    let Some(arr) = obj["repositories"].as_array() else {
        return;
    };
    let mut live_by_id: HashMap<String, PluginRepository> = state
        .plugin_repos
        .iter()
        .map(|r| (r.id.clone(), r.clone()))
        .collect();
    let mut tomb_by_id: HashMap<String, u64> = meta
        .plugin_tombstones
        .iter()
        .map(|t| (t.repo_id.clone(), t.updated_at))
        .collect();

    for (idx, r) in arr.iter().enumerate() {
        let Some(repo_id) = r["repoId"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let r_ts = r["updatedAt"].as_u64().unwrap_or(0);
        let r_del = r["deleted"].as_bool().unwrap_or(false);

        let local_live_ts = live_by_id.get(repo_id).map(|x| x.updated_at);
        let local_tomb_ts = tomb_by_id.get(repo_id).copied();
        let local_ts = local_live_ts.into_iter().chain(local_tomb_ts).max().unwrap_or(0);

        if local_ts > r_ts || (local_ts == r_ts && !r_del && local_tomb_ts == Some(local_ts)) {
            continue;
        }
        if r_del {
            live_by_id.remove(repo_id);
            tomb_by_id.insert(repo_id.to_string(), r_ts);
        } else {
            tomb_by_id.remove(repo_id);
            let murl = r["manifestUrl"].as_str().unwrap_or_default().trim();
            if murl.is_empty() {
                continue;
            }
            let enabled = r["enabled"].as_bool().unwrap_or(true);
            let order = r["order"].as_u64().map(|o| o as usize).unwrap_or(idx);
            let accepted_at = r["acceptedAt"].as_u64();

            // B1: If fetch failed, keep a placeholder repo instead of dropping it!
            let mut repo = fetched_repos.get(repo_id).cloned().unwrap_or_else(|| {
                make_unresolved_plugin_repo(
                    repo_id.to_string(),
                    murl.to_string(),
                    enabled,
                    order,
                    accepted_at,
                    r_ts,
                    &r["plugins"],
                )
            });
            repo.enabled = enabled;
            repo.order = order;
            repo.accepted_at = accepted_at;
            repo.updated_at = r_ts;
            if let Some(carr) = r["plugins"].as_array() {
                for item in &mut repo.plugins {
                    if let Some(ch) = carr
                        .iter()
                        .find(|x| x["pluginId"].as_str() == Some(item.id.as_str()))
                    {
                        item.enabled = ch["enabled"].as_bool().unwrap_or(true);
                        if let Some(o) = ch["order"].as_u64() {
                            item.order = o as usize;
                        }
                    }
                }
                repo.plugins.sort_by_key(|p| p.order);
            }
            live_by_id.insert(repo_id.to_string(), repo);
        }
    }

    let mut repos: Vec<PluginRepository> = live_by_id.into_values().collect();
    repos.sort_by_key(|r| r.order);
    state.plugin_repos = repos;
    meta.plugin_tombstones = tomb_by_id
        .into_iter()
        .map(|(repo_id, updated_at)| PluginTombstone { repo_id, updated_at })
        .collect();
    prune_tombstones(meta, now);
}

pub fn apply_settings_desktop(obj: &Value, state: &mut DesktopState) {
    let Some(vals) = obj["values"].as_object() else {
        return;
    };
    if let Some(scale) = vals.get("uiScalePercent").and_then(|v| v.as_u64()) {
        state.ui_scale_percent = (scale as u32).clamp(75, 100);
    }
    if let Some(icon) = vals.get("appIcon").and_then(|v| v.as_str()) {
        state.app_icon = crate::normalize_app_icon(icon).to_string();
    }
    if vals.get("amoledModeVersion").and_then(|v| v.as_u64()) == Some(1) {
        if let Some(am) = vals.get("amoledPureBlack").and_then(|v| v.as_bool()) {
            state.amoled_pure_black = am;
        }
    }
    if let Some(nav) = vals.get("navigationStyle").and_then(|v| v.as_str()) {
        if matches!(nav, "SIDEBAR_LEFT" | "SIDEBAR_COLLAPSED" | "TOP_BAR") {
            state.navigation_style = nav.to_string();
        }
    }
    if let Some(ah) = vals.get("sidebarAutoHide").and_then(|v| v.as_bool()) {
        state.sidebar_auto_hide = ah;
    }
    if let Some(pe) = vals.get("pluginsEnabled").and_then(|v| v.as_bool()) {
        state.plugins_enabled = pe;
    }
    if let Some(sp) = vals
        .get("subtitlePrefs")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
    {
        state.subtitle_prefs = sp;
    }
    if let Some(pp) = vals
        .get("playbackPrefs")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
    {
        state.playback_prefs = pp;
    }
    if let Some(al) = vals.get("audioLanguage").and_then(|v| v.as_str()) {
        state.playback_prefs.audio_language = crate::normalize_audio_language(al).to_string();
    } else {
        state.playback_prefs.audio_language =
            crate::normalize_audio_language(&state.playback_prefs.audio_language).to_string();
    }
    if let Some(spv) = vals.get("seekPreviewImagesEnabled").and_then(|v| v.as_bool()) {
        state.playback_prefs.seek_preview_images_enabled = spv;
    }
    if let Some(hp) = vals
        .get("homePrefs")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
    {
        state.home_prefs = hp;
    }
}

// =========================================================================
// HTTP Sync Operations (parameterized by base_url for offline unit testing)
// =========================================================================

fn decode_enc_key(session: &StoredAccountSession) -> Result<[u8; 32], String> {
    let vec = b64url_decode(&session.enc_key_b64)?;
    if vec.len() != 32 {
        return Err("Invalid stored encryption key; please sign in again".to_string());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&vec);
    Ok(key)
}

async fn send_authed(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    session: &mut StoredAccountSession,
    build: impl Fn(&str) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, String> {
    let mut resp = build(&session.access_token)
        .header("apikey", PUBLISHABLE_KEY)
        .send()
        .await
        .map_err(|e| format!("Sync network error: {e}"))?;
    if resp.status().as_u16() == 401 {
        *session = refresh_access_token_at(base_url, client, config_dir, session)
            .await
            .map_err(|e| e.to_string())?;
        resp = build(&session.access_token)
            .header("apikey", PUBLISHABLE_KEY)
            .send()
            .await
            .map_err(|e| format!("Sync network error: {e}"))?;
    }
    Ok(resp)
}

async fn fetch_sections_from(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    session: &mut StoredAccountSession,
    sections: &[&str],
) -> Result<Vec<Value>, String> {
    let list = sections.join(",");
    let url = format!(
        "{base_url}/rest/v1/quern_sync_sections?user_id=eq.{}&section=in.({list})&select=section,revision,encrypted,payload,updated_at",
        urlencoding::encode(&session.user_id)
    );
    let resp = send_authed(base_url, client, config_dir, session, |tok| {
        client.get(&url).header("Authorization", format!("Bearer {tok}"))
    })
    .await?;
    if !resp.status().is_success() {
        return Err(format!("Sync pull failed ({})", resp.status()));
    }
    resp.json::<Vec<Value>>()
        .await
        .map_err(|e| format!("Sync parse error: {e}"))
}

enum UploadOutcome {
    Saved(i64),
    Conflict,
}

async fn upload_section_once(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    session: &mut StoredAccountSession,
    enc_key: &[u8; 32],
    device_id: &str,
    section: &str,
    encrypted: bool,
    last_rev: i64,
    payload_val: &Value,
) -> Result<UploadOutcome, String> {
    let plain = serde_json::to_string(payload_val).map_err(|e| e.to_string())?;
    let payload_str = if encrypted {
        encrypt_v1(&plain, enc_key)?
    } else {
        plain
    };

    let insert = last_rev <= 0;
    let url = if insert {
        format!("{base_url}/rest/v1/quern_sync_sections")
    } else {
        format!(
            "{base_url}/rest/v1/quern_sync_sections?user_id=eq.{}&section=eq.{}&revision=eq.{}",
            urlencoding::encode(&session.user_id),
            urlencoding::encode(section),
            last_rev
        )
    };

    let body = if insert {
        json!({
            "user_id": session.user_id,
            "section": section,
            "payload": payload_str,
            "encrypted": encrypted,
            "updated_by": device_id
        })
    } else {
        json!({
            "payload": payload_str,
            "encrypted": encrypted,
            "updated_by": device_id
        })
    };

    let resp = send_authed(base_url, client, config_dir, session, |tok| {
        let req = if insert {
            client.post(&url)
        } else {
            client.patch(&url)
        };
        req.header("Authorization", format!("Bearer {tok}"))
            .header("Prefer", "return=representation")
            .header("Content-Type", "application/json")
            .json(&body)
    })
    .await?;

    let status = resp.status();
    if status.as_u16() == 409 {
        return Ok(UploadOutcome::Conflict);
    }
    if !status.is_success() {
        return Err(format!("Sync push failed for {section} ({status})"));
    }
    let rows: Vec<Value> = resp.json().await.unwrap_or_default();
    let Some(first) = rows.first() else {
        return Ok(UploadOutcome::Conflict);
    };
    let new_rev = first["revision"].as_i64().unwrap_or(last_rev + 1);
    Ok(UploadOutcome::Saved(new_rev))
}

fn decode_row_payload(row: &Value, encrypted: bool, enc_key: &[u8; 32]) -> Option<String> {
    let payload_str = match row["payload"].as_str() {
        Some(s) => s.to_string(),
        None => match row.get("payload") {
            Some(v) if !v.is_null() => v.to_string(),
            _ => return None,
        },
    };
    if encrypted {
        decrypt_v1(&payload_str, enc_key)
    } else {
        Some(payload_str)
    }
}

pub struct PushSectionResult {
    pub pushed: bool,
    pub remote_merged: Option<ResolvedRemoteSection>,
}

pub async fn push_section_with_conflict_retry(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    session: &mut StoredAccountSession,
    enc_key: &[u8; 32],
    section: &str,
    encrypted: bool,
    state: &mut DesktopState,
    meta: &mut SyncMeta,
    now: u64,
) -> Result<PushSectionResult, String> {
    // P2, P4, Step 7 & Step 8: Never create a `secrets` row and never push unless an existing remote
    // `secrets` row was pulled successfully AND at least one profile PIN, Debrid key, or media server is dirty locally.
    if section == "secrets" {
        let rev = meta.revisions.get("secrets").copied().unwrap_or(0);
        if !meta.secrets_pulled
            || rev <= 0
            || (meta.dirty_pin_profiles.is_empty()
                && meta.dirty_debrid_services.is_empty()
                && meta.dirty_server_ids.is_empty())
        {
            return Ok(PushSectionResult {
                pushed: false,
                remote_merged: None,
            });
        }
    }
    let pushed_dirty_pins: HashMap<String, u64> = if section == "secrets" {
        meta.dirty_pin_profiles.clone()
    } else {
        HashMap::new()
    };
    let pushed_dirty_debrid: HashMap<String, u64> = if section == "secrets" {
        meta.dirty_debrid_services.clone()
    } else {
        HashMap::new()
    };
    let pushed_dirty_servers: HashMap<String, u64> = if section == "secrets" {
        meta.dirty_server_ids.clone()
    } else {
        HashMap::new()
    };
    let debrid_keys = if section == "secrets" {
        debrid::load_all_keys(config_dir)
    } else {
        HashMap::new()
    };
    let local_servers = if section == "secrets" {
        servers::load_all_servers(config_dir)
    } else {
        Vec::new()
    };
    let Some(local_payload) = build_section_payload_with_secrets(
        section,
        state,
        meta,
        &debrid_keys,
        &local_servers,
        now,
    )
    else {
        return Ok(PushSectionResult {
            pushed: false,
            remote_merged: None,
        });
    };
    let h = hash_json(&local_payload);
    if meta.hashes.get(section).map(|s| s.as_str()) == Some(h.as_str()) {
        // When `secrets` payload hash already matches the server hash, clear the included dirty maps.
        if section == "secrets" {
            for (pid, pushed_ts) in &pushed_dirty_pins {
                if meta.dirty_pin_profiles.get(pid).copied().unwrap_or(0) <= *pushed_ts {
                    meta.dirty_pin_profiles.remove(pid);
                }
            }
            for (svc, pushed_ts) in &pushed_dirty_debrid {
                if meta.dirty_debrid_services.get(svc).copied().unwrap_or(0) <= *pushed_ts {
                    meta.dirty_debrid_services.remove(svc);
                }
            }
            for (sid, pushed_ts) in &pushed_dirty_servers {
                if meta.dirty_server_ids.get(sid).copied().unwrap_or(0) <= *pushed_ts {
                    meta.dirty_server_ids.remove(sid);
                }
            }
        }
        return Ok(PushSectionResult {
            pushed: false,
            remote_merged: None,
        });
    }

    let last_rev = meta.revisions.get(section).copied().unwrap_or(0);
    match upload_section_once(
        base_url,
        client,
        config_dir,
        session,
        enc_key,
        &meta.device_id,
        section,
        encrypted,
        last_rev,
        &local_payload,
    )
    .await?
    {
        UploadOutcome::Saved(new_rev) => {
            meta.revisions.insert(section.to_string(), new_rev);
            meta.hashes.insert(section.to_string(), h);
            meta.raw_sections.insert(section.to_string(), local_payload);
            if section == "settings" {
                meta.last_synced_theme = Some(state.theme.clone());
                meta.last_synced_language = Some(state.language.clone());
            } else if section == "secrets" {
                for (pid, pushed_ts) in &pushed_dirty_pins {
                    if meta.dirty_pin_profiles.get(pid).copied().unwrap_or(0) <= *pushed_ts {
                        meta.dirty_pin_profiles.remove(pid);
                    }
                }
                for (svc, pushed_ts) in &pushed_dirty_debrid {
                    if meta.dirty_debrid_services.get(svc).copied().unwrap_or(0) <= *pushed_ts {
                        meta.dirty_debrid_services.remove(svc);
                    }
                }
                for (sid, pushed_ts) in &pushed_dirty_servers {
                    if meta.dirty_server_ids.get(sid).copied().unwrap_or(0) <= *pushed_ts {
                        meta.dirty_server_ids.remove(sid);
                    }
                }
            }
            return Ok(PushSectionResult {
                pushed: true,
                remote_merged: None,
            });
        }
        UploadOutcome::Conflict => {
            // Pull latest server row, merge, rebuild, and retry ONCE
            let remote_rows =
                fetch_sections_from(base_url, client, config_dir, session, &[section]).await?;
            let mut merged_for_caller: Option<ResolvedRemoteSection> = None;
            if let Some(row) = remote_rows.first() {
                let remote_rev = row["revision"].as_i64().unwrap_or(0);
                let remote_enc = row["encrypted"].as_bool().unwrap_or(false);
                if let Some(plain) = decode_row_payload(row, remote_enc, enc_key) {
                    if let Ok(val) = serde_json::from_str::<Value>(&plain) {
                        let resolved1 = resolve_remote_section_io(client, section, val.clone(), state).await;
                        apply_resolved_section_to_state(resolved1, state, meta, now);
                        merged_for_caller = Some(resolve_remote_section_io(client, section, val, state).await);
                    }
                }
                meta.revisions.insert(section.to_string(), remote_rev);
            } else {
                meta.revisions.insert(section.to_string(), 0);
            }

            let refreshed_debrid = if section == "secrets" {
                debrid::load_all_keys(config_dir)
            } else {
                HashMap::new()
            };
            let refreshed_servers = if section == "secrets" {
                servers::load_all_servers(config_dir)
            } else {
                Vec::new()
            };
            let Some(merged_payload) = build_section_payload_with_secrets(
                section,
                state,
                meta,
                &refreshed_debrid,
                &refreshed_servers,
                now,
            )
            else {
                return Ok(PushSectionResult {
                    pushed: false,
                    remote_merged: merged_for_caller,
                });
            };
            let merged_hash = hash_json(&merged_payload);
            let retry_rev = meta.revisions.get(section).copied().unwrap_or(0);
            match upload_section_once(
                base_url,
                client,
                config_dir,
                session,
                enc_key,
                &meta.device_id,
                section,
                encrypted,
                retry_rev,
                &merged_payload,
            )
            .await?
            {
                UploadOutcome::Saved(new_rev) => {
                    meta.revisions.insert(section.to_string(), new_rev);
                    meta.hashes.insert(section.to_string(), merged_hash);
                    meta.raw_sections.insert(section.to_string(), merged_payload);
                    if section == "settings" {
                        meta.last_synced_theme = Some(state.theme.clone());
                        meta.last_synced_language = Some(state.language.clone());
                    } else if section == "secrets" {
                        for (pid, pushed_ts) in &pushed_dirty_pins {
                            if meta.dirty_pin_profiles.get(pid).copied().unwrap_or(0) <= *pushed_ts {
                                meta.dirty_pin_profiles.remove(pid);
                            }
                        }
                        for (svc, pushed_ts) in &pushed_dirty_debrid {
                            if meta.dirty_debrid_services.get(svc).copied().unwrap_or(0) <= *pushed_ts {
                                meta.dirty_debrid_services.remove(svc);
                            }
                        }
                        for (sid, pushed_ts) in &pushed_dirty_servers {
                            if meta.dirty_server_ids.get(sid).copied().unwrap_or(0) <= *pushed_ts {
                                meta.dirty_server_ids.remove(sid);
                            }
                        }
                    }
                    Ok(PushSectionResult {
                        pushed: true,
                        remote_merged: merged_for_caller,
                    })
                }
                UploadOutcome::Conflict => {
                    Err(format!("Sync conflict persisted for section '{section}'"))
                }
            }
        }
    }
}

async fn write_device_row(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    session: &mut StoredAccountSession,
    device_id: &str,
    app_version: &str,
    now: u64,
) -> Result<(), String> {
    let payload = serde_json::to_string(&build_device_payload(app_version, now))
        .map_err(|e| e.to_string())?;
    let body = json!({
        "user_id": session.user_id,
        "section": format!("device_{device_id}"),
        "payload": payload,
        "encrypted": false,
        "updated_by": device_id
    });
    let url = format!("{base_url}/rest/v1/quern_sync_sections?on_conflict=user_id,section");
    let resp = send_authed(base_url, client, config_dir, session, |tok| {
        client
            .post(&url)
            .header("Authorization", format!("Bearer {tok}"))
            .header("Prefer", "resolution=merge-duplicates,return=minimal")
            .header("Content-Type", "application/json")
            .json(&body)
    })
    .await?;
    if !resp.status().is_success() {
        return Err(format!("Failed writing device row ({})", resp.status()));
    }
    Ok(())
}

/// B3: Lock-safe full two-way sync.
/// Snapshots state under `state_lock`, runs all network I/O outside the lock,
/// then re-reads the latest disk state under `state_lock` and applies only remote merges
/// so concurrent local saves (e.g. playback progress) are never overwritten.
/// Also persists `sync_meta` even when individual section pushes fail, and reports per-section errors.
pub async fn sync_all_two_way_locked(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    app_version: &str,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
) -> Result<SyncRunOutcome, String> {
    sync_all_two_way_with_confirmation_locked(
        base_url,
        client,
        config_dir,
        app_version,
        state_lock,
        read_disk,
        write_disk,
        None,
    )
    .await
}

fn parse_recovery_rows(rows: &[Value]) -> Vec<RecoveryRemoteRow> {
    rows.iter()
        .filter_map(|r| {
            let sec = r["section"].as_str()?;
            if !is_encrypted_section(sec) {
                return None;
            }
            let rev = r["revision"].as_i64().unwrap_or(0);
            if rev <= 0 {
                return None;
            }
            let enc = r["encrypted"].as_bool().unwrap_or(false);
            let payload = match r["payload"].as_str() {
                Some(s) => Some(s.to_string()),
                None => match r.get("payload") {
                    Some(v) if !v.is_null() => Some(v.to_string()),
                    _ => None,
                },
            };
            let updated_at_ms = parse_server_time_ms(r["updated_at"].as_str());
            Some(RecoveryRemoteRow {
                section: sec.to_string(),
                revision: rev,
                encrypted: enc,
                payload,
                updated_at_ms,
            })
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub async fn sync_all_two_way_with_confirmation_locked(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    app_version: &str,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
    confirmed_fresh_start: Option<PublicFreshStartOffer>,
) -> Result<SyncRunOutcome, String> {
    let (mut session, enc_key, mut working_state, mut meta, now) = {
        let _guard = state_lock.lock().await;
        let session = load_session(config_dir).ok_or("Not signed in")?;
        if session.needs_reauth {
            let snapshot = read_disk();
            return Ok(SyncRunOutcome {
                session,
                state: snapshot,
                state_changed: false,
                section_errors: vec![
                    "Session expired — enter your password to sign in again.".to_string(),
                ],
            });
        }
        let enc_key = decode_enc_key(&session)?;
        let mut meta = load_sync_meta(config_dir);
        let now = now_ms();
        prune_tombstones(&mut meta, now);
        if meta.sync_user_id != session.user_id {
            let switching_from_other_user = !meta.sync_user_id.is_empty();
            meta.sync_user_id = session.user_id.clone();
            meta.revisions.clear();
            meta.hashes.clear();
            meta.raw_sections.clear();
            meta.favorite_tombstones.clear();
            meta.progress_tombstones.clear();
            meta.plugin_tombstones.clear();
            meta.last_synced_theme = None;
            meta.last_synced_language = None;
            meta.secrets_pulled = false;
            meta.dirty_pin_profiles.clear();
            meta.key_fingerprint.clear();
            meta.key_mismatch = false;
            meta.restore_pending = false;
            meta.fresh_start_offer = None;
            // B3: Keep pre-sign-in dirty Debrid keys & media servers on first link (empty sync_user_id);
            // only clear if switching from a different user account.
            if switching_from_other_user {
                meta.dirty_debrid_services.clear();
                meta.dirty_server_ids.clear();
            }
        }
        let snapshot = read_disk();
        (session, enc_key, snapshot, meta, now)
    };

    let started_dirty_pins = meta.dirty_pin_profiles.clone();
    let started_dirty_debrid = meta.dirty_debrid_services.clone();
    let started_dirty_servers = meta.dirty_server_ids.clone();
    let verify = password_recovery_needs_verification(
        &enc_key,
        &meta.key_fingerprint,
        meta.restore_pending,
        meta.key_mismatch,
    );

    // Network I/O outside lock
    let section_keys: Vec<&str> = ACTIVE_SECTIONS.iter().map(|(k, _)| *k).collect();
    let mut rows =
        fetch_sections_from(base_url, client, config_dir, &mut session, &section_keys).await?;

    // Order matters: apply `profiles` before `secrets` so PINs always find their profile.
    rows.sort_by_key(|r| match r["section"].as_str() {
        Some("profiles") => 0u8,
        Some("secrets") => 2u8,
        _ => 1u8,
    });
    // P4: Do NOT set `secrets_pulled = true` when no `secrets` row exists on the server.

    let mut remote_merges_for_commit: Vec<ResolvedRemoteSection> = Vec::new();
    let mut section_errors: Vec<String> = Vec::new();

    // 1. Apply public sections normally (and encrypted sections when no verification pass is required).
    for row in &rows {
        let Some(sec) = row["section"].as_str() else {
            continue;
        };
        let enc = row["encrypted"].as_bool().unwrap_or(false);
        if verify && is_encrypted_section(sec) {
            continue;
        }
        let rev = row["revision"].as_i64().unwrap_or(0);
        let last_seen = meta.revisions.get(sec).copied().unwrap_or(0);
        let has_unresolved = (sec == "addons" && working_state.addons.iter().any(|a| a.unresolved))
            || (sec == "plugins" && working_state.plugin_repos.iter().any(|r| r.unresolved));
        if rev <= last_seen && !has_unresolved {
            continue;
        }
        if let Some(plain) = decode_row_payload(row, enc, &enc_key) {
            if let Ok(val) = serde_json::from_str::<Value>(&plain) {
                let resolved =
                    resolve_remote_section_io(client, sec, val, &working_state).await;
                apply_resolved_section_to_state(resolved.clone(), &mut working_state, &mut meta, now);
                remote_merges_for_commit.push(resolved);
                meta.revisions.insert(sec.to_string(), rev);
                let cur_debrid = if sec == "secrets" {
                    debrid::load_all_keys(config_dir)
                } else {
                    HashMap::new()
                };
                let cur_servers = if sec == "secrets" {
                    servers::load_all_servers(config_dir)
                } else {
                    Vec::new()
                };
                if let Some(rebuilt) = build_section_payload_with_secrets(
                    sec,
                    &working_state,
                    &meta,
                    &cur_debrid,
                    &cur_servers,
                    now,
                ) {
                    meta.hashes.insert(sec.to_string(), hash_json(&rebuilt));
                }
            }
        }
    }

    // 2. Run PasswordRecovery verification on ALL encrypted rows before any encrypted push.
    if verify {
        let confirmed_ref = confirmed_fresh_start.as_ref().filter(|c| {
            meta.fresh_start_offer
                .as_ref()
                .map(|active| active.generation == c.generation && active.revisions == c.revisions)
                .unwrap_or(false)
        });
        let private_keys: Vec<&str> = ACTIVE_SECTIONS
            .iter()
            .filter(|&&(_, enc)| enc)
            .map(|&(k, _)| k)
            .collect();
        let mut private_rows = parse_recovery_rows(&rows);
        let cur_debrid = debrid::load_all_keys(config_dir);
        let cur_servers = servers::load_all_servers(config_dir);
        let user_tmdb = tmdb::load_user_tmdb_config(config_dir);
        let incomplete_addons = working_state.addons.iter().any(|a| a.unresolved);
        let prev_fp_initial = meta.key_fingerprint.clone();
        let restoring = meta.restore_pending;

        for attempt in 0..2 {
            let prev_fp = if attempt == 0 { prev_fp_initial.as_str() } else { "" };
            let confirmed_arg = if attempt == 0 { confirmed_ref } else { None };
            let applied_readable = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, i64, Value)>::new()));
            let replaced_rows = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, i64, Value)>::new()));
            let applied_for_cb = applied_readable.clone();
            let replaced_for_cb = replaced_rows.clone();
            let local_revs_snapshot = meta.revisions.clone();
            let working_snapshot = working_state.clone();
            let meta_snapshot = meta.clone();

            let outcome = reconcile_private_rows(
                &private_rows,
                &enc_key,
                prev_fp,
                session.signed_in_at_ms,
                restoring,
                |sec| local_revs_snapshot.get(sec).copied().unwrap_or(0),
                incomplete_addons,
                session.session_generation,
                confirmed_arg,
                |sec| {
                    build_recovery_local_payload(
                        sec,
                        &working_snapshot,
                        &meta_snapshot,
                        &cur_debrid,
                        &cur_servers,
                        user_tmdb.clone(),
                        now,
                    )
                },
                |row, parsed| {
                    let sec = row.section.clone();
                    let rev = row.revision;
                    let applied_for_cb = applied_for_cb.clone();
                    async move {
                        if let Ok(mut g) = applied_for_cb.lock() {
                            g.push((sec, rev, parsed));
                        }
                        Ok(())
                    }
                },
                |row, copy| {
                    let sec = row.section.clone();
                    let last_rev = row.revision;
                    let base_url = base_url.to_string();
                    let client = client.clone();
                    let config_dir = config_dir.clone();
                    let device_id = meta_snapshot.device_id.clone();
                    let mut sess_clone = session.clone();
                    let replaced_for_cb = replaced_for_cb.clone();
                    async move {
                        match upload_section_once(
                            &base_url,
                            &client,
                            &config_dir,
                            &mut sess_clone,
                            &enc_key,
                            &device_id,
                            &sec,
                            true,
                            last_rev,
                            &copy,
                        )
                        .await
                        {
                            Ok(UploadOutcome::Saved(new_rev)) => {
                                if let Ok(mut g) = replaced_for_cb.lock() {
                                    g.push((sec, new_rev, copy));
                                }
                                Ok(())
                            }
                            Ok(UploadOutcome::Conflict) => Err(ReconcileError::Conflict),
                            Err(e) => Err(ReconcileError::Other(e)),
                        }
                    }
                },
            )
            .await;

            // Apply readable decrypted rows before evaluating conflicts or remaining offers.
            let applied_list = applied_readable.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
            for (sec, rev, val) in applied_list {
                let resolved = resolve_remote_section_io(client, &sec, val, &working_state).await;
                apply_resolved_section_to_state(resolved.clone(), &mut working_state, &mut meta, now);
                remote_merges_for_commit.push(resolved);
                meta.revisions.insert(sec.clone(), rev);
                if let Some(rebuilt) = build_section_payload_with_secrets(
                    &sec,
                    &working_state,
                    &meta,
                    &cur_debrid,
                    &cur_servers,
                    now,
                ) {
                    meta.hashes.insert(sec, hash_json(&rebuilt));
                }
            }

            // Record completed CAS replacements even if a later row conflicted.
            let replaced_list = replaced_rows.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
            for (sec, new_rev, copy) in replaced_list {
                meta.revisions.insert(sec.clone(), new_rev);
                meta.hashes.insert(sec.clone(), hash_json(&copy));
                if sec == "secrets" {
                    meta.secrets_pulled = true;
                    meta.raw_sections.insert("secrets".to_string(), copy);
                }
            }

            match outcome {
                Ok(ReconcileOutcome::Complete { new_fingerprint }) => {
                    meta.key_fingerprint = new_fingerprint;
                    meta.restore_pending = false;
                    meta.key_mismatch = false;
                    meta.fresh_start_offer = None;
                    break;
                }
                Ok(ReconcileOutcome::BlockedNewerOrUndated) => {
                    meta.key_mismatch = true;
                    meta.fresh_start_offer = None;
                    section_errors.push(
                        "Encrypted account data could not be read with the current password. Enter the account password that matches your other devices.".to_string(),
                    );
                    break;
                }
                Ok(ReconcileOutcome::NeedsFreshStart { offer }) => {
                    meta.key_mismatch = true;
                    meta.fresh_start_offer = Some(offer);
                    section_errors.push(
                        "Older encrypted account data could not be read. Review and confirm Start fresh if you want to replace it with this device.".to_string(),
                    );
                    break;
                }
                Err(ReconcileError::Conflict) if attempt == 0 => {
                    // CAS conflict: re-read winning private rows without reusing consent!
                    if let Ok(fresh_rows) =
                        fetch_sections_from(base_url, client, config_dir, &mut session, &private_keys).await
                    {
                        private_rows = parse_recovery_rows(&fresh_rows);
                        continue;
                    }
                    meta.key_mismatch = true;
                    meta.fresh_start_offer = None;
                    section_errors.push("Recovery conflict: could not re-read encrypted rows.".to_string());
                    break;
                }
                Err(ReconcileError::Conflict) => {
                    meta.key_mismatch = true;
                    meta.fresh_start_offer = None;
                    section_errors.push("Recovery conflict while replacing encrypted rows.".to_string());
                    break;
                }
                Err(ReconcileError::Other(e)) => {
                    meta.key_mismatch = true;
                    section_errors.push(format!("recovery: {e}"));
                    break;
                }
            }
        }
    }

    // Push changed sections independently so one failing section never stops the others.
    // While key_mismatch is true, encrypted sections MUST NOT be pushed!
    let block_encrypted = meta.key_mismatch
        || password_recovery_needs_verification(
            &enc_key,
            &meta.key_fingerprint,
            meta.restore_pending,
            meta.key_mismatch,
        );
    for &(sec, enc) in ACTIVE_SECTIONS {
        if block_encrypted && enc {
            continue;
        }
        match push_section_with_conflict_retry(
            base_url,
            client,
            config_dir,
            &mut session,
            &enc_key,
            sec,
            enc,
            &mut working_state,
            &mut meta,
            now,
        )
        .await
        {
            Ok(res) => {
                if let Some(merged) = res.remote_merged {
                    remote_merges_for_commit.push(merged);
                }
            }
            Err(e) => {
                section_errors.push(format!("{sec}: {e}"));
            }
        }
    }

    if let Err(e) = write_device_row(
        base_url,
        client,
        config_dir,
        &mut session,
        &meta.device_id,
        app_version,
        now,
    )
    .await
    {
        section_errors.push(format!("device: {e}"));
    }

    // Re-acquire lock, re-read latest disk state, apply ONLY remote merges, ALWAYS save sync_meta
    let _guard = state_lock.lock().await;
    let mut latest = read_disk();
    let disk_meta = load_sync_meta(config_dir);
    let latest_raw_secrets = meta.raw_sections.get("secrets").cloned();
    let state_changed = !remote_merges_for_commit.is_empty();
    for resolved in remote_merges_for_commit {
        apply_resolved_section_to_state(resolved, &mut latest, &mut meta, now);
    }
    if let Some(raw_sec) = latest_raw_secrets {
        meta.raw_sections.insert("secrets".to_string(), raw_sec);
    }
    merge_concurrent_disk_tombstones(&disk_meta, &mut meta, &latest, now);
    for (pid, disk_ts) in &disk_meta.dirty_pin_profiles {
        if *disk_ts > started_dirty_pins.get(pid).copied().unwrap_or(0) {
            meta.dirty_pin_profiles.insert(pid.clone(), *disk_ts);
        }
    }
    for (svc, disk_ts) in &disk_meta.dirty_debrid_services {
        if *disk_ts > started_dirty_debrid.get(svc).copied().unwrap_or(0) {
            meta.dirty_debrid_services.insert(svc.clone(), *disk_ts);
        }
    }
    for (sid, disk_ts) in &disk_meta.dirty_server_ids {
        if *disk_ts > started_dirty_servers.get(sid).copied().unwrap_or(0) {
            meta.dirty_server_ids.insert(sid.clone(), *disk_ts);
        }
    }
    // B1 & B2: Under STATE_LOCK with the merged dirty maps, always mirror `secrets` (TMDB + Debrid + servers)
    // from `meta.raw_sections["secrets"]` so upgraded PCs populate local secrets even if rev didn't change,
    // and any secret saved concurrently during sync is never overwritten.
    if let Some(raw_sec) = meta.raw_sections.get("secrets") {
        if let Some((api_key, lang)) = extract_synced_tmdb_from_secrets(raw_sec) {
            tmdb::save_synced_tmdb_config(config_dir, &api_key, &lang);
        }
        apply_remote_debrid_from_secrets(config_dir, raw_sec, &meta.dirty_debrid_services);
        apply_remote_servers_from_secrets(config_dir, raw_sec, &meta.dirty_server_ids);
    }
    latest.last_sync_at = now;
    save_sync_meta(config_dir, &meta)?;
    write_disk(&latest)?;

    Ok(SyncRunOutcome {
        session,
        state: latest,
        state_changed,
        section_errors,
    })
}

/// B3: Lock-safe debounced push of pending local sections.
pub async fn push_pending_sections_locked(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
) -> Result<SyncRunOutcome, String> {
    let (mut session, enc_key, mut working_state, mut meta, now) = {
        let _guard = state_lock.lock().await;
        let session = load_session(config_dir).ok_or("Not signed in")?;
        if session.needs_reauth {
            let snapshot = read_disk();
            return Ok(SyncRunOutcome {
                session,
                state: snapshot,
                state_changed: false,
                section_errors: vec![
                    "Session expired — enter your password to sign in again.".to_string(),
                ],
            });
        }
        let enc_key = decode_enc_key(&session)?;
        let mut meta = load_sync_meta(config_dir);
        let now = now_ms();
        prune_tombstones(&mut meta, now);
        let snapshot = read_disk();
        (session, enc_key, snapshot, meta, now)
    };

    let started_dirty_pins = meta.dirty_pin_profiles.clone();
    let started_dirty_debrid = meta.dirty_debrid_services.clone();
    let started_dirty_servers = meta.dirty_server_ids.clone();
    let mut pushed_any = false;
    let mut remote_merges_for_commit: Vec<ResolvedRemoteSection> = Vec::new();
    let mut section_errors: Vec<String> = Vec::new();

    let block_encrypted = password_recovery_needs_verification(
        &enc_key,
        &meta.key_fingerprint,
        meta.restore_pending,
        meta.key_mismatch,
    );
    for &(sec, enc) in ACTIVE_SECTIONS {
        if block_encrypted && enc {
            continue;
        }
        match push_section_with_conflict_retry(
            base_url,
            client,
            config_dir,
            &mut session,
            &enc_key,
            sec,
            enc,
            &mut working_state,
            &mut meta,
            now,
        )
        .await
        {
            Ok(res) => {
                if res.pushed {
                    pushed_any = true;
                }
                if let Some(merged) = res.remote_merged {
                    remote_merges_for_commit.push(merged);
                }
            }
            Err(e) => {
                section_errors.push(format!("{sec}: {e}"));
            }
        }
    }

    // Re-acquire lock, re-read latest disk state, preserve any concurrent local edits!
    let _guard = state_lock.lock().await;
    let mut latest = read_disk();
    let disk_meta = load_sync_meta(config_dir);
    let latest_raw_secrets = meta.raw_sections.get("secrets").cloned();
    let state_changed = !remote_merges_for_commit.is_empty();
    for resolved in remote_merges_for_commit {
        apply_resolved_section_to_state(resolved, &mut latest, &mut meta, now);
    }
    if let Some(raw_sec) = latest_raw_secrets {
        meta.raw_sections.insert("secrets".to_string(), raw_sec);
    }
    merge_concurrent_disk_tombstones(&disk_meta, &mut meta, &latest, now);
    for (pid, disk_ts) in &disk_meta.dirty_pin_profiles {
        if *disk_ts > started_dirty_pins.get(pid).copied().unwrap_or(0) {
            meta.dirty_pin_profiles.insert(pid.clone(), *disk_ts);
        }
    }
    for (svc, disk_ts) in &disk_meta.dirty_debrid_services {
        if *disk_ts > started_dirty_debrid.get(svc).copied().unwrap_or(0) {
            meta.dirty_debrid_services.insert(svc.clone(), *disk_ts);
        }
    }
    for (sid, disk_ts) in &disk_meta.dirty_server_ids {
        if *disk_ts > started_dirty_servers.get(sid).copied().unwrap_or(0) {
            meta.dirty_server_ids.insert(sid.clone(), *disk_ts);
        }
    }
    // B2: Apply synced TMDB + Debrid + servers under STATE_LOCK using the merged dirty maps
    // so a secret saved concurrently during push/conflict retry is never overwritten.
    if let Some(raw_sec) = meta.raw_sections.get("secrets") {
        if let Some((api_key, lang)) = extract_synced_tmdb_from_secrets(raw_sec) {
            tmdb::save_synced_tmdb_config(config_dir, &api_key, &lang);
        }
        apply_remote_debrid_from_secrets(config_dir, raw_sec, &meta.dirty_debrid_services);
        apply_remote_servers_from_secrets(config_dir, raw_sec, &meta.dirty_server_ids);
    }
    if pushed_any || state_changed {
        latest.last_sync_at = now;
        write_disk(&latest)?;
    }
    save_sync_meta(config_dir, &meta)?;

    Ok(SyncRunOutcome {
        session,
        state: latest,
        state_changed,
        section_errors,
    })
}

/// Preserve any explicit tombstones recorded on disk while network I/O was in flight.
fn merge_concurrent_disk_tombstones(
    disk_meta: &SyncMeta,
    meta: &mut SyncMeta,
    latest: &DesktopState,
    now: u64,
) {
    let live_favs: HashSet<(&str, &str)> = latest
        .favorites
        .iter()
        .map(|f| (f.profile_id.as_str(), f.content_id.as_str()))
        .collect();
    for t in &disk_meta.favorite_tombstones {
        if live_favs.contains(&(t.profile_id.as_str(), t.content_id.as_str())) {
            continue;
        }
        if let Some(existing) = meta
            .favorite_tombstones
            .iter_mut()
            .find(|x| x.profile_id == t.profile_id && x.content_id == t.content_id)
        {
            existing.updated_at = existing.updated_at.max(t.updated_at);
        } else {
            meta.favorite_tombstones.push(t.clone());
        }
    }

    let live_prog: HashSet<(&str, &str)> = latest
        .progress
        .iter()
        .map(|p| (p.profile_id.as_str(), p.content_id.as_str()))
        .collect();
    for t in &disk_meta.progress_tombstones {
        if live_prog.contains(&(t.profile_id.as_str(), t.content_id.as_str())) {
            continue;
        }
        if let Some(existing) = meta
            .progress_tombstones
            .iter_mut()
            .find(|x| x.profile_id == t.profile_id && x.content_id == t.content_id)
        {
            existing.updated_at = existing.updated_at.max(t.updated_at);
        } else {
            meta.progress_tombstones.push(t.clone());
        }
    }

    let live_repos: HashSet<&str> = latest.plugin_repos.iter().map(|r| r.id.as_str()).collect();
    for t in &disk_meta.plugin_tombstones {
        if live_repos.contains(t.repo_id.as_str()) {
            continue;
        }
        if let Some(existing) = meta
            .plugin_tombstones
            .iter_mut()
            .find(|x| x.repo_id == t.repo_id)
        {
            existing.updated_at = existing.updated_at.max(t.updated_at);
        } else {
            meta.plugin_tombstones.push(t.clone());
        }
    }

    prune_tombstones(meta, now);
}

/// Sign out: flush pending pushes (unless `force == true` or `needs_reauth == true`),
/// best-effort server logout (skipped when `needs_reauth == true`), clear DPAPI session
/// and reset local sync meta while keeping `device_id`.
pub(crate) async fn sign_out_with_flush_at(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    force: bool,
) -> Result<(), String> {
    let needs_reauth = {
        let _guard = state_lock.lock().await;
        load_session(config_dir)
            .map(|s| s.needs_reauth)
            .unwrap_or(false)
    };

    if !force && !needs_reauth {
        let (mut session, enc_key, mut working_state, mut meta, now) = {
            let _guard = state_lock.lock().await;
            let Some(session) = load_session(config_dir) else {
                clear_session(config_dir);
                let _ = clear_sync_meta_for_sign_out(config_dir);
                return Ok(());
            };
            let enc_key = decode_enc_key(&session)?;
            let meta = load_sync_meta(config_dir);
            let snapshot = read_disk();
            (session, enc_key, snapshot, meta, now_ms())
        };

        let block_encrypted = password_recovery_needs_verification(
            &enc_key,
            &meta.key_fingerprint,
            meta.restore_pending,
            meta.key_mismatch,
        );
        // Reachability check + flush all dirty sections
        let _ = fetch_sections_from(base_url, client, config_dir, &mut session, &["settings"]).await?;
        for &(sec, enc) in ACTIVE_SECTIONS {
            if block_encrypted && enc {
                continue;
            }
            let _ = push_section_with_conflict_retry(
                base_url,
                client,
                config_dir,
                &mut session,
                &enc_key,
                sec,
                enc,
                &mut working_state,
                &mut meta,
                now,
            )
            .await?;
        }
        let _guard = state_lock.lock().await;
        let _ = save_sync_meta(config_dir, &meta);
    }

    if !needs_reauth {
        if let Some(mut session) = load_session(config_dir) {
            let logout_url = format!("{base_url}/auth/v1/logout?scope=local");
            let _ = send_authed(base_url, client, config_dir, &mut session, |tok| {
                client
                    .post(&logout_url)
                    .header("Authorization", format!("Bearer {tok}"))
            })
            .await;
        }
    }

    let _guard = state_lock.lock().await;
    clear_session(config_dir);
    tmdb::clear_synced_tmdb_config(config_dir);
    debrid::clear_all_keys(config_dir);
    servers::clear_all_servers(config_dir);
    let _ = clear_sync_meta_for_sign_out(config_dir);
    Ok(())
}

pub async fn sign_out_with_flush(
    client: &Client,
    config_dir: &PathBuf,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    force: bool,
) -> Result<(), String> {
    sign_out_with_flush_at(SUPABASE_URL, client, config_dir, state_lock, read_disk, force).await
}

/// Calls Supabase `rpc/quern_delete_my_account`, then clears local session and sync meta (keeping `device_id`).
pub async fn delete_account_remote(
    client: &Client,
    config_dir: &PathBuf,
    state_lock: &AsyncMutex<()>,
) -> Result<(), String> {
    let mut session = {
        let _guard = state_lock.lock().await;
        load_session(config_dir).ok_or("Not signed in")?
    };
    let url = format!("{SUPABASE_URL}/rest/v1/rpc/quern_delete_my_account");
    let resp = send_authed(SUPABASE_URL, client, config_dir, &mut session, |tok| {
        client
            .post(&url)
            .header("Authorization", format!("Bearer {tok}"))
            .header("Content-Type", "application/json")
            .json(&json!({}))
    })
    .await?;
    if !resp.status().is_success() {
        return Err(format!("Account deletion failed ({})", resp.status()));
    }
    let _guard = state_lock.lock().await;
    clear_session(config_dir);
    tmdb::clear_synced_tmdb_config(config_dir);
    debrid::clear_all_keys(config_dir);
    servers::clear_all_servers(config_dir);
    let _ = clear_sync_meta_for_sign_out(config_dir);
    Ok(())
}


#[cfg(test)]
mod sync_tests {
    use super::*;
    use crate::account::{save_session, StoredAccountSession};
    use crate::addons::InstalledAddon;
    use crate::crypto::b64url_encode;
    use crate::plugins::{PluginItem, PluginRepository};
    use crate::{CollectionFolder, HomeCollection};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "quern_sync_test_{}_{}_{}",
            name,
            std::process::id(),
            now_ms()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    fn sample_addon(id: &str, name: &str, url: &str, priority: usize) -> InstalledAddon {
        InstalledAddon {
            id: id.to_string(),
            name: name.to_string(),
            version: "1.0.0".to_string(),
            description: String::new(),
            logo: None,
            manifest_url: url.to_string(),
            base_url: "https://example.invalid".to_string(),
            enabled: true,
            priority,
            types: vec!["movie".to_string()],
            supports_meta: true,
            supports_stream: true,
            supports_subtitles: false,
            catalogs: Vec::new(),
            unresolved: false,
        }
    }

    fn make_test_session(enc_key: &[u8; 32]) -> StoredAccountSession {
        StoredAccountSession {
            user_id: "00000000-0000-0000-0000-000000000001".to_string(),
            email: "test@example.invalid".to_string(),
            access_token: "test-access-token".to_string(),
            refresh_token: "test-refresh-token".to_string(),
            enc_key_b64: b64url_encode(enc_key),
            needs_reauth: false,
            signed_in_at_ms: 0,
            session_generation: 0,
        }
    }

    #[test]
    fn round_trip_all_sections_matches_android_format() {
        let now = 1_750_000_000_000u64;
        let mut state = DesktopState::default();
        state.language = "ar".to_string();
        state.theme = "EMERALD".to_string();
        state.ui_scale_percent = 90;
        state.amoled_pure_black = true;
        state.navigation_style = "TOP_BAR".to_string();
        state.addons = vec![sample_addon(
            "addon.a",
            "Addon A",
            "https://addon-a.example.invalid/manifest.json",
            0,
        )];
        state.hidden_catalog_keys = vec!["addon.a::movie::popular".to_string()];
        state.home_row_order = vec!["addon.a::movie::popular".to_string()];
        state.profiles = vec![UserProfile {
            id: "main".to_string(),
            name: "Owner".to_string(),
            avatar_color_hex: 0xFF123456,
            avatar_key: Some("astronaut".to_string()),
            avatar_url: None,
            background_key: Some("crystal_emerald".to_string()),
            background_url: None,
            pin_code: None,
        }];
        state.favorites = vec![FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt0000001".to_string(),
            title: "Sample Movie".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: Some("2024".to_string()),
            rating: Some("8.1".to_string()),
            updated_at: now,
        }];
        state.progress = vec![WatchProgressItem {
            profile_id: "main".to_string(),
            content_id: "tt0000002".to_string(),
            title: "Sample Series".to_string(),
            media_type: "series".to_string(),
            poster_url: None,
            backdrop_url: None,
            position_ms: 120_000,
            duration_ms: 2_400_000,
            episode_id: Some("tt0000002:1:2".to_string()),
            episode_label: Some("S1E2".to_string()),
            updated_at: now,
        }];
        state.collections = vec![HomeCollection {
            id: "col-1".to_string(),
            name: "Sci-Fi".to_string(),
            pinned: true,
            folders: vec![CollectionFolder {
                id: "f-1".to_string(),
                title: "Top".to_string(),
                source: "DISCOVER".to_string(),
                source_id: "878".to_string(),
                discover_by: Some("GENRE".to_string()),
                media_type: Some("MOVIE".to_string()),
                sort: Some("POPULAR".to_string()),
                image: None,
            }],
        }];
        state.plugin_repos = vec![PluginRepository {
            id: "repo-1".to_string(),
            name: "Repo One".to_string(),
            version: "1.0.0".to_string(),
            description: String::new(),
            manifest_url: "https://repo.example.invalid/repo.json".to_string(),
            enabled: true,
            order: 0,
            accepted_at: Some(now),
            updated_at: now,
            plugins: vec![PluginItem {
                id: "p-1".to_string(),
                name: "Plugin One".to_string(),
                version: "1.0.0".to_string(),
                script_url: "https://repo.example.invalid/p1.js".to_string(),
                sha256: None,
                types: vec!["movie".to_string()],
                hosts: vec!["api.example.invalid".to_string()],
                enabled: true,
                order: 0,
                consecutive_failures: 0,
                auto_disabled: false,
            }],
            unresolved: false,
        }];

        let meta = SyncMeta::default();
        for &(sec, enc) in ACTIVE_SECTIONS {
            let payload = build_section_payload(sec, &state, &meta, now).expect("payload");
            let ver_key = if sec == "collections" { "version" } else { "formatVersion" };
            assert_eq!(payload[ver_key], 1, "section {sec} must carry {ver_key}=1");
            if enc {
                let key = [7u8; 32];
                let blob = encrypt_v1(&payload.to_string(), &key).expect("encrypt");
                let dec_str = decrypt_v1(&blob, &key).expect("decrypt");
                let dec: Value = serde_json::from_str(&dec_str).expect("parse json");
                assert_eq!(dec, payload, "encrypted round-trip mismatch on {sec}");
            }
        }
    }

    #[test]
    fn preserves_unknown_android_fields_on_rewrite() {
        let now = 1_750_000_000_000u64;
        let mut state = DesktopState::default();
        let mut meta = SyncMeta::default();

        // Simulate Android-authored settings with extra fields
        let remote_settings = json!({
            "version": 1,
            "values": {
                "language": "ENGLISH",
                "theme": "SAPPHIRE",
                "playerBufferMs": 45000,
                "androidTvOnlyFlag": true
            }
        });
        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "settings".to_string(),
                raw: remote_settings,
            },
            &mut state,
            &mut meta,
            now,
        );
        assert_eq!(state.theme, "AURORA");
        assert_eq!(state.language, "en");

        // User changes theme on Windows; Android-only keys must survive
        state.theme = "AMETHYST".to_string();
        let rebuilt = build_settings_payload(&state, &meta, meta.raw_sections.get("settings"));
        assert_eq!(rebuilt["values"]["theme"], "AMETHYST");
        assert_eq!(rebuilt["values"]["playerBufferMs"], 45000);
        assert_eq!(rebuilt["values"]["androidTvOnlyFlag"], true);
    }

    #[test]
    fn tombstones_merge_and_expire_after_60_days() {
        let base_ts = 1_700_000_000_000u64;
        let mut state = DesktopState::default();
        let mut meta = SyncMeta::default();
        state.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt100".to_string(),
            title: "Old Movie".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: base_ts,
        });

        // Remote tombstone with newer timestamp removes local live item
        let remote = json!({
            "version": 1,
            "items": [{
                "profileId": "main",
                "contentId": "tt100",
                "deleted": true,
                "updatedAt": base_ts + 5000
            }]
        });
        merge_favorites_from_remote(&remote, &mut state, &mut meta, base_ts + 6000);
        assert!(state.favorites.is_empty());
        assert_eq!(meta.favorite_tombstones.len(), 1);

        // After > 60 days, tombstone is pruned
        let after_61_days = base_ts + 5000 + TOMBSTONE_TTL_MS + 1000;
        prune_tombstones(&mut meta, after_61_days);
        assert!(meta.favorite_tombstones.is_empty());
    }

    #[test]
    fn settings_desktop_isolation_and_device_id_survives_sign_out() {
        let dir = temp_dir("desktop_iso");
        let mut meta = load_sync_meta(&dir);
        let original_device_id = meta.device_id.clone();
        assert!(!original_device_id.is_empty());
        meta.revisions.insert("settings_desktop".to_string(), 4);
        meta.sync_user_id = "user-1".to_string();
        save_sync_meta(&dir, &meta).unwrap();

        let _ = clear_sync_meta_for_sign_out(&dir);
        let after = load_sync_meta(&dir);
        assert_eq!(after.device_id, original_device_id);
        assert!(after.revisions.is_empty());
        assert!(after.sync_user_id.is_empty());

        // Verify settings_desktop payload stays isolated from shared settings
        let mut st = DesktopState::default();
        st.ui_scale_percent = 85;
        st.app_icon = "EMERALD".to_string();
        st.navigation_style = "SIDEBAR_COLLAPSED".to_string();
        let payload = build_settings_desktop_payload(&st, None);
        assert_eq!(payload["values"]["uiScalePercent"], 85);
        assert_eq!(payload["values"]["appIcon"], "EMERALD");
        assert_eq!(payload["values"]["navigationStyle"], "SIDEBAR_COLLAPSED");
        assert!(payload["values"].get("theme").is_none());

        // Legacy/unknown appIcon falls back to AMOLED (Ruby)
        let mut st2 = DesktopState::default();
        apply_settings_desktop(&json!({ "values": { "appIcon": "LEGACY_UNKNOWN" } }), &mut st2);
        assert_eq!(st2.app_icon, "AMOLED");
        apply_settings_desktop(&json!({ "values": { "appIcon": "ROSE_GOLD" } }), &mut st2);
        assert_eq!(st2.app_icon, "ROSE_GOLD");

        // AudioLanguage enum round-trip + fallback on unknown value
        let mut st_audio = DesktopState::default();
        st_audio.playback_prefs.audio_language = "JAPANESE".to_string();
        let audio_payload = build_settings_desktop_payload(&st_audio, None);
        assert_eq!(audio_payload["values"]["audioLanguage"], json!("JAPANESE"));
        assert_eq!(
            audio_payload["values"]["playbackPrefs"]["audioLanguage"],
            json!("JAPANESE")
        );
        let mut st_audio_loaded = DesktopState::default();
        apply_settings_desktop(&audio_payload, &mut st_audio_loaded);
        assert_eq!(st_audio_loaded.playback_prefs.audio_language, "JAPANESE");
        apply_settings_desktop(
            &json!({ "values": { "audioLanguage": "UNKNOWN_LANG" } }),
            &mut st_audio_loaded,
        );
        assert_eq!(st_audio_loaded.playback_prefs.audio_language, "ORIGINAL");
        // Older saved state without audioLanguage defaults to ORIGINAL
        let old_prefs: crate::PlaybackPreferences = serde_json::from_value(json!({})).unwrap();
        assert_eq!(old_prefs.audio_language, "ORIGINAL");
        // Shared `settings` payload must never contain `appIcon`
        let shared = build_settings_payload(&st, &meta, None);
        assert!(shared["values"].get("appIcon").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn conflict_retry_pulls_merges_and_retries_once() {
        let dir = temp_dir("conflict_retry");
        let enc_key = [42u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        // Remote row at rev 2 has favorite tt_remote; client thinks rev is 1
        let remote_payload = json!({
            "version": 1,
            "items": [{
                "profileId": "main",
                "contentId": "tt_remote",
                "title": "From TV",
                "mediaType": "movie",
                "updatedAt": 1_750_000_000_500u64,
                "deleted": false
            }]
        });
        let remote_enc = encrypt_v1(&remote_payload.to_string(), &enc_key).unwrap();
        let remote_row = json!([{
            "section": "favorites",
            "encrypted": true,
            "payload": remote_enc,
            "revision": 2
        }]);

        let patch_attempts = Arc::new(StdMutex::new(0usize));
        let patch_attempts_srv = patch_attempts.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 16384];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let resp_body = if first_line.starts_with("PATCH ") {
                    let mut count = patch_attempts_srv.lock().unwrap();
                    *count += 1;
                    if *count == 1 {
                        // First PATCH conflicts (empty array)
                        "[]".to_string()
                    } else {
                        // Retry PATCH succeeds with rev 3
                        serde_json::to_string(&json!([{"revision": 3}])).unwrap()
                    }
                } else {
                    // GET returns remote rev 2
                    serde_json::to_string(&remote_row).unwrap()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let client = Client::new();
        let mut sess = session.clone();
        let mut state = DesktopState::default();
        state.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt_local".to_string(),
            title: "From PC".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: 1_750_000_000_900u64,
        });
        let mut meta = load_sync_meta(&dir);
        meta.revisions.insert("favorites".to_string(), 1);

        let res = push_section_with_conflict_retry(
            &format!("http://{addr}"),
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "favorites",
            true,
            &mut state,
            &mut meta,
            1_750_000_001_000u64,
        )
        .await
        .expect("conflict retry should succeed");

        assert!(res.pushed);
        assert!(res.remote_merged.is_some());
        assert_eq!(*patch_attempts.lock().unwrap(), 2);
        assert_eq!(meta.revisions.get("favorites").copied(), Some(3));
        assert!(state.favorites.iter().any(|f| f.content_id == "tt_local"));
        assert!(state.favorites.iter().any(|f| f.content_id == "tt_remote"));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn b1_unresolved_addon_and_plugin_repo_round_trip_without_deletion() {
        // Fake manifest server serving 2 valid addons; 3rd URL points to a closed port
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        // Bind and immediately drop a second listener to get a guaranteed-unreachable port
        let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let body = if first_line.contains("/a1/manifest.json") {
                    json!({
                        "id": "test.addon.1",
                        "name": "Addon One",
                        "version": "1.0.0",
                        "resources": ["catalog", "stream"],
                        "types": ["movie"],
                        "catalogs": []
                    })
                    .to_string()
                } else {
                    json!({
                        "id": "test.addon.3",
                        "name": "Addon Three",
                        "version": "1.0.0",
                        "resources": ["catalog", "stream"],
                        "types": ["movie"],
                        "catalogs": []
                    })
                    .to_string()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let url1 = format!("http://{addr}/a1/manifest.json");
        let url2_fail = format!("http://{dead_addr}/a2/manifest.json");
        let url3 = format!("http://{addr}/a3/manifest.json");

        let remote_addons = json!({
            "version": 1,
            "addons": [
                { "manifestUrl": url1, "name": "Addon One", "enabled": true, "order": 0 },
                { "manifestUrl": url2_fail, "name": "Offline Addon", "enabled": true, "order": 1 },
                { "manifestUrl": url3, "name": "Addon Three", "enabled": false, "order": 2 }
            ]
        });

        let client = Client::builder().timeout(Duration::from_secs(2)).build().unwrap();
        let mut state = DesktopState::default();
        let mut meta = SyncMeta::default();
        let now = 1_750_000_000_000u64;

        let resolved = resolve_remote_section_io(&client, "addons", remote_addons, &state).await;
        apply_resolved_section_to_state(resolved, &mut state, &mut meta, now);

        assert_eq!(state.addons.len(), 3, "failed addon must not be dropped");
        assert!(!state.addons[0].unresolved);
        assert!(state.addons[1].unresolved, "failed addon must be marked unresolved");
        assert_eq!(state.addons[1].name, "Offline Addon");
        assert!(!state.addons[2].unresolved);
        assert!(!state.addons[2].enabled);

        // Rebuild payload: all 3 must round-trip in the exact same order
        let rebuilt = build_addons_payload(&state, meta.raw_sections.get("addons"));
        let arr = rebuilt["addons"].as_array().unwrap();
        assert_eq!(arr.len(), 3);
        assert_eq!(arr[0]["manifestUrl"], url1);
        assert_eq!(arr[0]["order"], 0);
        assert_eq!(arr[1]["manifestUrl"], url2_fail);
        assert_eq!(arr[1]["name"], "Offline Addon");
        assert_eq!(arr[1]["order"], 1);
        assert_eq!(arr[2]["manifestUrl"], url3);
        assert_eq!(arr[2]["enabled"], false);
        assert_eq!(arr[2]["order"], 2);

        // Same check for an unreachable plugin repo
        let dead_repo_url = format!("http://{dead_addr}/repo.json");
        let remote_plugins = json!({
            "version": 1,
            "repositories": [{
                "repoId": "repo-offline",
                "manifestUrl": dead_repo_url,
                "enabled": true,
                "order": 0,
                "acceptedAt": now,
                "updatedAt": now,
                "deleted": false,
                "plugins": [{ "pluginId": "p1", "enabled": true, "order": 0 }]
            }]
        });
        let resolved_plugins =
            resolve_remote_section_io(&client, "plugins", remote_plugins, &state).await;
        apply_resolved_section_to_state(resolved_plugins, &mut state, &mut meta, now);
        assert_eq!(state.plugin_repos.len(), 1);
        assert!(state.plugin_repos[0].unresolved);
        let rebuilt_plugins =
            build_plugins_payload(&state, &meta, meta.raw_sections.get("plugins"), now);
        let repos = rebuilt_plugins["repositories"].as_array().unwrap();
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0]["repoId"], "repo-offline");
        assert_eq!(repos[0]["manifestUrl"], dead_repo_url);

        server.abort();
    }

    #[test]
    fn b2_conflict_merge_adds_remote_favorite_and_later_save_creates_no_tombstone() {
        let dir = temp_dir("b2_no_false_tombstone");
        let now = 1_750_000_000_000u64;
        let mut state = DesktopState::default();
        let mut meta = load_sync_meta(&dir);

        // Conflict merge adds remote favorite tt_remote
        let remote = json!({
            "version": 1,
            "items": [{
                "profileId": "main",
                "contentId": "tt_remote",
                "title": "Remote Fav",
                "mediaType": "movie",
                "updatedAt": now,
                "deleted": false
            }]
        });
        merge_favorites_from_remote(&remote, &mut state, &mut meta, now);
        save_sync_meta(&dir, &meta).unwrap();
        assert_eq!(state.favorites.len(), 1);
        assert_eq!(state.favorites[0].content_id, "tt_remote");

        // Later save_desktop_state (without tt_remote) must NOT create a tombstone
        let stale_state = DesktopState::default();
        clear_tombstones_for_live_items(&dir, &stale_state);
        let after_save = load_sync_meta(&dir);
        assert!(
            after_save.favorite_tombstones.is_empty(),
            "stale save must never fabricate tombstones"
        );

        // Explicit UI deletion DOES create a tombstone
        record_favorite_deletion(&dir, &stale_state, "main", "tt_remote", None);
        let after_explicit = load_sync_meta(&dir);
        assert_eq!(after_explicit.favorite_tombstones.len(), 1);
        assert_eq!(after_explicit.favorite_tombstones[0].content_id, "tt_remote");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rapid_favorite_remove_and_readd_ends_live_in_both_call_orders() {
        let now = now_ms();
        let initial_ts = now.saturating_sub(10_000);
        let deleted_at = now.saturating_sub(100);
        let readd_ts = now;

        let make_fav = |ts: u64| FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt_rapid".to_string(),
            title: "Rapid Toggle".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: ts,
        };

        // Order A: record_favorite_deletion runs BEFORE save_desktop_state(re-added)
        let dir_a = temp_dir("rapid_fav_order_a");
        let mut disk_a = DesktopState::default();
        disk_a.favorites.push(make_fav(initial_ts));
        record_favorite_deletion(&dir_a, &disk_a, "main", "tt_rapid", Some(deleted_at));
        assert_eq!(load_sync_meta(&dir_a).favorite_tombstones.len(), 1);

        let mut readded_a = DesktopState::default();
        readded_a.favorites.push(make_fav(readd_ts));
        clear_tombstones_for_live_items(&dir_a, &readded_a);
        assert!(
            load_sync_meta(&dir_a).favorite_tombstones.is_empty(),
            "Order A: re-add must clear tombstone"
        );
        let payload_a = build_favorites_payload(&readded_a, &load_sync_meta(&dir_a), None, now);
        let items_a = payload_a["items"].as_array().unwrap();
        assert_eq!(items_a.len(), 1);
        assert_eq!(items_a[0]["deleted"], false);
        let _ = fs::remove_dir_all(&dir_a);

        // Order B: save_desktop_state(re-added) runs BEFORE stale record_favorite_deletion
        let dir_b = temp_dir("rapid_fav_order_b");
        let mut readded_b = DesktopState::default();
        readded_b.favorites.push(make_fav(readd_ts));
        clear_tombstones_for_live_items(&dir_b, &readded_b);
        record_favorite_deletion(&dir_b, &readded_b, "main", "tt_rapid", Some(deleted_at));
        assert!(
            load_sync_meta(&dir_b).favorite_tombstones.is_empty(),
            "Order B: stale deletion must not tombstone newer live item"
        );
        let payload_b = build_favorites_payload(&readded_b, &load_sync_meta(&dir_b), None, now);
        let items_b = payload_b["items"].as_array().unwrap();
        assert_eq!(items_b.len(), 1);
        assert_eq!(items_b[0]["deleted"], false);
        let _ = fs::remove_dir_all(&dir_b);
    }

    #[tokio::test]
    async fn b3_local_save_during_slow_push_is_not_lost() {
        let dir = temp_dir("b3_concurrent_save");
        let enc_key = [99u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let disk_state_path = dir.join("desktop_state.json");
        let mut initial = DesktopState::default();
        initial.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt_initial".to_string(),
            title: "Initial".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: 1_750_000_000_100u64,
        });
        fs::write(&disk_state_path, serde_json::to_string(&initial).unwrap()).unwrap();

        // Pre-seed revisions for all sections except favorites so only favorites pushes
        let mut meta = load_sync_meta(&dir);
        let now = 1_750_000_000_200u64;
        for &(sec, _) in ACTIVE_SECTIONS {
            if sec != "favorites" {
                meta.revisions.insert(sec.to_string(), 1);
                if let Some(p) = build_section_payload(sec, &initial, &meta, now) {
                    meta.hashes.insert(sec.to_string(), hash_json(&p));
                }
            } else {
                meta.revisions.insert(sec.to_string(), 1);
            }
        }
        save_sync_meta(&dir, &meta).unwrap();

        // Slow fake server: holds PATCH open for 180ms so a concurrent local save runs mid-flight
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 16384];
                let _ = sock.read(&mut buf).await;
                tokio::time::sleep(Duration::from_millis(180)).await;
                let body = serde_json::to_string(&json!([{"revision": 2}])).unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let state_lock = Arc::new(AsyncMutex::new(()));
        let path_for_read = disk_state_path.clone();
        let path_for_write = disk_state_path.clone();
        let lock_for_save = state_lock.clone();
        let path_for_save = disk_state_path.clone();

        // Spawn concurrent local save 40ms after push starts (while PATCH is in flight)
        let concurrent_save = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let _guard = lock_for_save.lock().await;
            let mut st: DesktopState =
                serde_json::from_str(&fs::read_to_string(&path_for_save).unwrap()).unwrap();
            st.progress.push(WatchProgressItem {
                profile_id: "main".to_string(),
                content_id: "tt_concurrent".to_string(),
                title: "Saved During Push".to_string(),
                media_type: "movie".to_string(),
                poster_url: None,
                backdrop_url: None,
                position_ms: 42_000,
                duration_ms: 100_000,
                episode_id: None,
                episode_label: None,
                updated_at: 1_750_000_000_500u64,
            });
            fs::write(&path_for_save, serde_json::to_string(&st).unwrap()).unwrap();
        });

        let client = Client::new();
        let outcome = push_pending_sections_locked(
            &format!("http://{addr}"),
            &client,
            &dir,
            &state_lock,
            move || serde_json::from_str(&fs::read_to_string(&path_for_read).unwrap()).unwrap(),
            move |st| {
                fs::write(&path_for_write, serde_json::to_string(st).unwrap())
                    .map_err(|e| e.to_string())
            },
        )
        .await
        .expect("push should succeed");

        concurrent_save.await.unwrap();

        let final_disk: DesktopState =
            serde_json::from_str(&fs::read_to_string(&disk_state_path).unwrap()).unwrap();
        assert!(
            final_disk.progress.iter().any(|p| p.content_id == "tt_concurrent"),
            "concurrent local save during slow push must not be lost"
        );
        assert!(outcome.state.progress.iter().any(|p| p.content_id == "tt_concurrent"));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn b4_shared_settings_preserves_remote_system_language_when_only_theme_changes() {
        let now = 1_750_000_000_000u64;
        let mut state = DesktopState::default();
        let mut meta = SyncMeta::default();

        // Remote has language "SYSTEM" and theme "RUBY"
        let remote_settings = json!({
            "version": 1,
            "values": {
                "language": "SYSTEM",
                "theme": "RUBY"
            }
        });
        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "settings".to_string(),
                raw: remote_settings,
            },
            &mut state,
            &mut meta,
            now,
        );

        // PC user changes ONLY theme to AURORA
        state.theme = "AURORA".to_string();
        let payload = build_settings_payload(&state, &meta, meta.raw_sections.get("settings"));
        assert_eq!(payload["values"]["theme"], "AURORA");
        assert_eq!(
            payload["values"]["language"], "SYSTEM",
            "unchanged language must preserve remote SYSTEM verbatim"
        );

        // Unrecognized theme value must never be written to remote settings
        state.theme = "UNKNOWN_DESKTOP_THEME".to_string();
        let payload2 = build_settings_payload(&state, &meta, meta.raw_sections.get("settings"));
        assert_eq!(payload2["values"]["theme"], "RUBY");

        // Explicit PC language change to Arabic maps to Android enum "ARABIC"
        state.language = "ar".to_string();
        let payload3 = build_settings_payload(&state, &meta, meta.raw_sections.get("settings"));
        assert_eq!(payload3["values"]["language"], "ARABIC");
    }

    #[test]
    fn secrets_round_trip_preserves_all_non_pin_fields_unchanged() {
        let now = 1_750_000_000_000u64;
        let salt = [0x11u8; 16];
        let old_hash = pin::hash_pin_with_salt("1111", &salt, pin::ITERATIONS).unwrap();
        let new_hash = pin::hash_pin_with_salt("9876", &salt, pin::ITERATIONS).unwrap();

        let remote_secrets = json!({
            "formatVersion": 1,
            "debrid": { "torbox": { "apiKey": "tb_sample_key", "enabled": true } },
            "servers": [{ "id": "srv1", "type": "jellyfin", "url": "https://media.example.invalid", "token": "tok" }],
            "tmdb": { "apiKey": "tmdb_user_key", "enabled": true },
            "trakt": { "clientId": "cid", "accessToken": "at", "refreshToken": "rt" },
            "futureUnknownSection": { "nested": [1, 2, 3], "flag": true },
            "profilePins": {
                "main": old_hash
            }
        });

        let mut state = DesktopState::default();
        let mut meta = SyncMeta::default();
        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "secrets".to_string(),
                raw: remote_secrets.clone(),
            },
            &mut state,
            &mut meta,
            now,
        );
        assert!(meta.secrets_pulled);
        assert_eq!(state.profiles[0].pin_code.as_deref(), Some(old_hash.as_str()));

        // Change PIN locally and rebuild `secrets` payload (no dirty debrid -> remote debrid preserved!)
        state.profiles[0].pin_code = Some(new_hash.clone());
        let rebuilt = build_secrets_payload(
            &state,
            meta.raw_sections.get("secrets"),
            &HashMap::new(),
            &HashMap::new(),
        );

        // Every non-PIN field (including remote `debrid`) must match remote byte-for-byte
        assert_eq!(rebuilt["debrid"], remote_secrets["debrid"]);
        assert_eq!(rebuilt["servers"], remote_secrets["servers"]);
        assert_eq!(rebuilt["tmdb"], remote_secrets["tmdb"]);
        assert_eq!(rebuilt["trakt"], remote_secrets["trakt"]);
        assert_eq!(rebuilt["futureUnknownSection"], remote_secrets["futureUnknownSection"]);
        assert_eq!(rebuilt["formatVersion"], remote_secrets["formatVersion"]);
        assert_eq!(rebuilt["profilePins"]["main"], new_hash);
    }

    #[test]
    fn secrets_pull_ignores_bad_pin_hashes() {
        let now = 1_750_000_000_000u64;
        let salt = [0x22u8; 16];
        let valid_hash = pin::hash_pin_with_salt("2468", &salt, pin::ITERATIONS).unwrap();

        let mut state = DesktopState::default();
        state.profiles.push(UserProfile {
            id: "guest".to_string(),
            name: "Guest".to_string(),
            avatar_color_hex: 0xFF123456,
            avatar_key: None,
            avatar_url: None,
            background_key: None,
            background_url: None,
            pin_code: None,
        });
        let mut meta = SyncMeta::default();

        let remote_secrets = json!({
            "formatVersion": 1,
            "profilePins": {
                "main": "1234",
                "guest": valid_hash
            }
        });
        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "secrets".to_string(),
                raw: remote_secrets,
            },
            &mut state,
            &mut meta,
            now,
        );

        // Plaintext "1234" must be ignored; valid PBKDF2 hash is accepted
        assert_eq!(state.profiles[0].pin_code, None);
        assert_eq!(state.profiles[1].pin_code.as_deref(), Some(valid_hash.as_str()));
    }

    #[tokio::test]
    async fn secrets_push_requires_prior_pull_and_only_touches_profile_pins() {
        let dir = temp_dir("secrets_push_guard");
        let enc_key = [77u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let salt = [0x33u8; 16];
        let new_hash = pin::hash_pin_with_salt("5555", &salt, pin::ITERATIONS).unwrap();
        let mut state = DesktopState::default();
        state.profiles[0].pin_code = Some(new_hash.clone());
        let mut meta = load_sync_meta(&dir);
        meta.dirty_pin_profiles.insert("main".to_string(), 1_750_000_000_000);
        meta.secrets_pulled = false; // NEVER pulled secrets!

        let client = Client::new();
        let mut sess = session.clone();
        // Must NOT push when secrets_pulled == false (even if base_url is unreachable)
        let res_blocked = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_000u64,
        )
        .await
        .expect("should skip push cleanly without network");
        assert!(!res_blocked.pushed);
        assert!(
            meta.dirty_pin_profiles.contains_key("main"),
            "dirty profile id stays set until a pull + push succeeds"
        );

        // Now simulate a prior pull with debrid/tmdb/trakt + push with fake server
        let original_secrets = json!({
            "formatVersion": 1,
            "debrid": { "realDebrid": { "token": "rd_secret" } },
            "tmdb": { "apiKey": "tmdb_secret" },
            "profilePins": {}
        });
        meta.raw_sections.insert("secrets".to_string(), original_secrets.clone());
        meta.revisions.insert("secrets".to_string(), 3);
        meta.secrets_pulled = true;

        let captured_body = Arc::new(StdMutex::new(String::new()));
        let captured_srv = captured_body.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 16384];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                *captured_srv.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).to_string();
                let resp_body = serde_json::to_string(&json!([{"revision": 4}])).unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let res_ok = push_section_with_conflict_retry(
            &format!("http://{addr}"),
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_500u64,
        )
        .await
        .expect("secrets push should succeed");
        assert!(res_ok.pushed);
        assert!(meta.dirty_pin_profiles.is_empty());
        assert_eq!(meta.revisions.get("secrets").copied(), Some(4));

        // Decrypt the pushed payload and verify ONLY profilePins changed
        let req_raw = captured_body.lock().unwrap().clone();
        let json_body_str = req_raw.split("\r\n\r\n").nth(1).unwrap();
        let req_json: Value = serde_json::from_str(json_body_str).unwrap();
        assert_eq!(req_json["encrypted"], true);
        let blob = req_json["payload"].as_str().unwrap();
        assert!(blob.starts_with("v1."));
        let decrypted: Value = serde_json::from_str(&decrypt_v1(blob, &enc_key).unwrap()).unwrap();
        assert_eq!(decrypted["debrid"], original_secrets["debrid"]);
        assert_eq!(decrypted["tmdb"], original_secrets["tmdb"]);
        assert_eq!(decrypted["profilePins"]["main"], new_hash);

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn p2_dirty_pin_survives_newer_remote_secrets_pull_and_non_dirty_takes_remote() {
        let now = 1_750_000_000_000u64;
        let salt = [0x55u8; 16];
        let local_main_hash = pin::hash_pin_with_salt("1111", &salt, pin::ITERATIONS).unwrap();
        let remote_main_hash = pin::hash_pin_with_salt("2222", &salt, pin::ITERATIONS).unwrap();
        let remote_guest_hash = pin::hash_pin_with_salt("3333", &salt, pin::ITERATIONS).unwrap();
        let remote_removed_hash = pin::hash_pin_with_salt("4444", &salt, pin::ITERATIONS).unwrap();

        let mut state = DesktopState::default();
        state.profiles[0].pin_code = Some(local_main_hash.clone());
        state.profiles.push(UserProfile {
            id: "guest".to_string(),
            name: "Guest".to_string(),
            avatar_color_hex: 0xFF111111,
            avatar_key: None,
            avatar_url: None,
            background_key: None,
            background_url: None,
            pin_code: None,
        });
        state.profiles.push(UserProfile {
            id: "removed".to_string(),
            name: "Removed".to_string(),
            avatar_color_hex: 0xFF222222,
            avatar_key: None,
            avatar_url: None,
            background_key: None,
            background_url: None,
            pin_code: None, // Locally removed PIN
        });

        let mut meta = SyncMeta::default();
        // Mark "main" (local change) and "removed" (local removal) dirty; "guest" is NOT dirty
        meta.dirty_pin_profiles.insert("main".to_string(), now - 1000);
        meta.dirty_pin_profiles.insert("removed".to_string(), now - 500);

        let remote_secrets = json!({
            "formatVersion": 1,
            "trakt": { "accessToken": "fresh_trakt_token" },
            "profilePins": {
                "main": remote_main_hash,
                "guest": remote_guest_hash,
                "removed": remote_removed_hash
            }
        });

        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "secrets".to_string(),
                raw: remote_secrets,
            },
            &mut state,
            &mut meta,
            now,
        );

        // Dirty "main" keeps local hash; non-dirty "guest" takes remote hash; dirty "removed" stays None
        assert_eq!(state.profiles[0].pin_code.as_deref(), Some(local_main_hash.as_str()));
        assert_eq!(state.profiles[1].pin_code.as_deref(), Some(remote_guest_hash.as_str()));
        assert_eq!(state.profiles[2].pin_code, None);

        // Rebuilt payload preserves fresh remote trakt token, pushes local "main" + remote "guest", omits "removed"
        let rebuilt = build_secrets_payload(
            &state,
            meta.raw_sections.get("secrets"),
            &HashMap::new(),
            &HashMap::new(),
        );
        assert_eq!(rebuilt["trakt"]["accessToken"], "fresh_trakt_token");
        assert_eq!(rebuilt["profilePins"]["main"], local_main_hash);
        assert_eq!(rebuilt["profilePins"]["guest"], remote_guest_hash);
        assert!(rebuilt["profilePins"].get("removed").is_none());
    }

    #[tokio::test]
    async fn p4_no_remote_secrets_row_never_creates_or_pushes_secrets() {
        let dir = temp_dir("p4_no_secrets_row");
        let enc_key = [88u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let salt = [0x66u8; 16];
        let local_hash = pin::hash_pin_with_salt("7777", &salt, pin::ITERATIONS).unwrap();
        let disk_state_path = dir.join("desktop_state.json");
        let mut initial = DesktopState::default();
        initial.profiles[0].pin_code = Some(local_hash.clone());
        fs::write(&disk_state_path, serde_json::to_string(&initial).unwrap()).unwrap();

        let mut meta = load_sync_meta(&dir);
        meta.sync_user_id = session.user_id.clone();
        meta.dirty_pin_profiles.insert("main".to_string(), now_ms());
        // Pre-seed hashes for all non-secrets sections so only secrets could possibly attempt a push
        let now = now_ms();
        for &(sec, _) in ACTIVE_SECTIONS {
            if sec != "secrets" {
                meta.revisions.insert(sec.to_string(), 1);
                if let Some(p) = build_section_payload(sec, &initial, &meta, now) {
                    meta.hashes.insert(sec.to_string(), hash_json(&p));
                }
            }
        }
        save_sync_meta(&dir, &meta).unwrap();

        let secrets_write_attempted = Arc::new(StdMutex::new(false));
        let swa_srv = secrets_write_attempted.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 16384];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                if (first_line.starts_with("POST ") || first_line.starts_with("PATCH "))
                    && req.contains("\"section\":\"secrets\"")
                {
                    *swa_srv.lock().unwrap() = true;
                }
                let resp_body = if first_line.starts_with("GET ") {
                    // Server has NO `secrets` row
                    "[]".to_string()
                } else {
                    // device_<id> upsert returns 200
                    "[]".to_string()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let state_lock = Arc::new(AsyncMutex::new(()));
        let path_r = disk_state_path.clone();
        let path_w = disk_state_path.clone();
        let client = Client::new();
        let outcome = sync_all_two_way_locked(
            &format!("http://{addr}"),
            &client,
            &dir,
            "1.12.0",
            &state_lock,
            move || serde_json::from_str(&fs::read_to_string(&path_r).unwrap()).unwrap(),
            move |st| {
                fs::write(&path_w, serde_json::to_string(st).unwrap()).map_err(|e| e.to_string())
            },
        )
        .await
        .expect("sync should complete");

        assert!(
            !*secrets_write_attempted.lock().unwrap(),
            "must NEVER create or push secrets when no remote secrets row exists"
        );
        let after_meta = load_sync_meta(&dir);
        assert!(!after_meta.secrets_pulled);
        assert!(after_meta.dirty_pin_profiles.contains_key("main"));
        assert_eq!(outcome.state.profiles[0].pin_code.as_deref(), Some(local_hash.as_str()));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn step5_leftover_set_then_remove_pin_clears_dirty_and_accepts_remote() {
        let dir = temp_dir("step5_leftover");
        let enc_key = [55u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let now = 1_750_000_000_000u64;
        let initial_secrets = json!({
            "formatVersion": 1,
            "profilePins": {}
        });
        let mut state = DesktopState::default();
        let mut meta = load_sync_meta(&dir);
        meta.secrets_pulled = true;
        meta.revisions.insert("secrets".to_string(), 2);
        meta.raw_sections
            .insert("secrets".to_string(), initial_secrets.clone());
        let base_payload =
            build_secrets_payload(&state, Some(&initial_secrets), &HashMap::new(), &HashMap::new());
        meta.hashes
            .insert("secrets".to_string(), hash_json(&base_payload));

        // User sets then removes PIN before any sync -> pin_code is back to None, but "main" is dirty
        state.profiles[0].pin_code = None;
        meta.dirty_pin_profiles.insert("main".to_string(), now);

        let client = Client::new();
        let mut sess = session.clone();
        let res = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            now + 100,
        )
        .await
        .expect("no-op push should succeed without network");
        assert!(!res.pushed);
        assert!(
            meta.dirty_pin_profiles.is_empty(),
            "dirty map must be cleared when rebuilt hash matches last synced hash"
        );

        // A later remote PIN for "main" is now applied cleanly
        let salt = [0x77u8; 16];
        let remote_hash = pin::hash_pin_with_salt("8080", &salt, pin::ITERATIONS).unwrap();
        let remote_secrets = json!({
            "formatVersion": 1,
            "profilePins": { "main": remote_hash }
        });
        apply_resolved_section_to_state(
            ResolvedRemoteSection::Generic {
                section: "secrets".to_string(),
                raw: remote_secrets,
            },
            &mut state,
            &mut meta,
            now + 200,
        );
        assert_eq!(state.profiles[0].pin_code.as_deref(), Some(remote_hash.as_str()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn secrets_parsing_reads_tmdb_user_key_without_changing_row() {
        let remote_secrets = json!({
            "formatVersion": 1,
            "tmdb": { "apiKey": "dummy_synced_tmdb_key", "language": "ar-SA" },
            "trakt": { "clientId": "c1", "accessToken": "t1" },
            "profilePins": {}
        });
        let parsed = extract_synced_tmdb_from_secrets(&remote_secrets).expect("tmdb parsed");
        assert_eq!(parsed.0, "dummy_synced_tmdb_key");
        assert_eq!(parsed.1, "ar-SA");

        // Rebuilding secrets payload never modifies tmdb or trakt fields
        let state = DesktopState::default();
        let rebuilt =
            build_secrets_payload(&state, Some(&remote_secrets), &HashMap::new(), &HashMap::new());
        assert_eq!(rebuilt["tmdb"], remote_secrets["tmdb"]);
        assert_eq!(rebuilt["trakt"], remote_secrets["trakt"]);
    }

    #[test]
    fn debrid_secrets_pull_applies_blank_as_removed_and_skips_dirty_services() {
        let dir = temp_dir("debrid_pull_dirty");
        let mut initial = HashMap::new();
        initial.insert(DebridServiceType::TorBox, "local_tb_new".to_string());
        initial.insert(DebridServiceType::RealDebrid, "local_rd_old".to_string());
        initial.insert(DebridServiceType::AllDebrid, "local_ad_old".to_string());
        debrid::save_all_keys(&dir, &initial).unwrap();

        // Mark TORBOX dirty locally; REAL_DEBRID and ALL_DEBRID and PREMIUMIZE are not dirty
        let mut dirty = HashMap::new();
        dirty.insert("TORBOX".to_string(), 1_750_000_000_000u64);

        let remote_secrets = json!({
            "formatVersion": 1,
            "debrid": {
                "TORBOX": "remote_tb_stale",
                "REAL_DEBRID": "",
                "PREMIUMIZE": "remote_pm_key"
            }
        });

        apply_remote_debrid_from_secrets(&dir, &remote_secrets, &dirty);
        let after = debrid::load_all_keys(&dir);
        // Dirty TORBOX keeps local value
        assert_eq!(after.get(&DebridServiceType::TorBox).map(String::as_str), Some("local_tb_new"));
        // Blank REAL_DEBRID -> removed
        assert!(!after.contains_key(&DebridServiceType::RealDebrid));
        // Missing ALL_DEBRID -> removed
        assert!(!after.contains_key(&DebridServiceType::AllDebrid));
        // Non-dirty PREMIUMIZE -> applied from remote
        assert_eq!(after.get(&DebridServiceType::Premiumize).map(String::as_str), Some("remote_pm_key"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn debrid_secrets_push_blocked_without_pull_or_rev_zero_and_dirty_cleared_by_matching_ts() {
        let dir = temp_dir("debrid_push_gate");
        let enc_key = [61u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let mut keys = HashMap::new();
        keys.insert(DebridServiceType::TorBox, "tb_dummy_key".to_string());
        debrid::save_all_keys(&dir, &keys).unwrap();

        let mut state = DesktopState::default();
        let mut meta = load_sync_meta(&dir);
        meta.dirty_debrid_services.insert("TORBOX".to_string(), 1_750_000_000_100);
        // Case 1: secrets_pulled = false, rev = 0 -> blocked
        let client = Client::new();
        let mut sess = session.clone();
        let r1 = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_200,
        )
        .await
        .expect("blocked cleanly");
        assert!(!r1.pushed);
        assert!(meta.dirty_debrid_services.contains_key("TORBOX"));

        // Case 2: secrets_pulled = true, rev = 0 -> still blocked (never create row)
        meta.secrets_pulled = true;
        meta.revisions.insert("secrets".to_string(), 0);
        let r2 = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_300,
        )
        .await
        .expect("blocked cleanly on rev 0");
        assert!(!r2.pushed);
        assert!(meta.dirty_debrid_services.contains_key("TORBOX"));

        // Case 3: rev = 2 and payload hash already equals last synced hash -> dirty cleared without network
        meta.revisions.insert("secrets".to_string(), 2);
        let existing_payload =
            build_secrets_payload(&state, None, &keys, &meta.dirty_debrid_services);
        meta.hashes.insert("secrets".to_string(), hash_json(&existing_payload));
        let r3 = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_400,
        )
        .await
        .expect("noop hash match");
        assert!(!r3.pushed);
        assert!(meta.dirty_debrid_services.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn b1_upgrade_pin_push_with_empty_local_debrid_keeps_remote_debrid_exact() {
        // Upgraded PC: raw_sections["secrets"] has remote {TORBOX, PREMIUMIZE},
        // local debrid_keys.dpapi is empty, user changes only a profile PIN.
        let salt = [0x91u8; 16];
        let pin_hash = pin::hash_pin_with_salt("2468", &salt, pin::ITERATIONS).unwrap();
        let mut state = DesktopState::default();
        state.profiles[0].pin_code = Some(pin_hash.clone());

        let remote_secrets = json!({
            "formatVersion": 1,
            "debrid": {
                "TORBOX": "remote_tb_key",
                "PREMIUMIZE": "remote_pm_key"
            },
            "profilePins": {}
        });

        let rebuilt = build_secrets_payload(
            &state,
            Some(&remote_secrets),
            &HashMap::new(), // empty local debrid_keys.dpapi
            &HashMap::new(), // no dirty debrid services
        );
        assert_eq!(rebuilt["debrid"], remote_secrets["debrid"]);
        assert_eq!(rebuilt["profilePins"]["main"], pin_hash);
    }

    #[test]
    fn b1_dirty_removed_torbox_drops_only_torbox_and_keeps_others() {
        let state = DesktopState::default();
        let remote_secrets = json!({
            "formatVersion": 1,
            "debrid": {
                "TORBOX": "remote_tb_key",
                "PREMIUMIZE": "remote_pm_key",
                "REAL_DEBRID": "remote_rd_key"
            },
            "profilePins": {}
        });

        let mut dirty_debrid = HashMap::new();
        dirty_debrid.insert("TORBOX".to_string(), 1_750_000_000_000u64);

        // Local storage has no TORBOX (user removed it); PREMIUMIZE & REAL_DEBRID are not dirty
        let rebuilt = build_secrets_payload(
            &state,
            Some(&remote_secrets),
            &HashMap::new(),
            &dirty_debrid,
        );
        assert!(rebuilt["debrid"].get("TORBOX").is_none());
        assert_eq!(rebuilt["debrid"]["PREMIUMIZE"], "remote_pm_key");
        assert_eq!(rebuilt["debrid"]["REAL_DEBRID"], "remote_rd_key");
    }

    #[tokio::test]
    async fn b2_concurrent_debrid_save_during_push_conflict_is_kept_and_non_dirty_remote_is_mirrored() {
        let dir = temp_dir("b2_push_conflict_debrid");
        let enc_key = [73u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let disk_state_path = dir.join("desktop_state.json");
        let initial = DesktopState::default();
        fs::write(&disk_state_path, serde_json::to_string(&initial).unwrap()).unwrap();

        // Start with TORBOX dirty locally; REAL_DEBRID is NOT dirty yet
        let mut init_keys = HashMap::new();
        init_keys.insert(DebridServiceType::TorBox, "local_tb_key".to_string());
        debrid::save_all_keys(&dir, &init_keys).unwrap();

        let mut meta = load_sync_meta(&dir);
        meta.sync_user_id = session.user_id.clone();
        meta.key_fingerprint = key_fingerprint(&enc_key);
        meta.secrets_pulled = true;
        let now = now_ms();
        for &(sec, _) in ACTIVE_SECTIONS {
            meta.revisions.insert(sec.to_string(), 1);
            if sec != "secrets" {
                if let Some(p) = build_section_payload(sec, &initial, &meta, now) {
                    meta.hashes.insert(sec.to_string(), hash_json(&p));
                }
            }
        }
        meta.dirty_debrid_services.insert("TORBOX".to_string(), now);
        save_sync_meta(&dir, &meta).unwrap();

        // Remote conflicting `secrets` row (rev 2) has:
        // - REAL_DEBRID: "remote_rd_stale" (concurrent task will save "local_rd_concurrent" + mark dirty!)
        // - PREMIUMIZE: "remote_pm_key" (non-dirty -> must be mirrored locally after commit!)
        let remote_secrets = json!({
            "formatVersion": 1,
            "debrid": {
                "REAL_DEBRID": "remote_rd_stale",
                "PREMIUMIZE": "remote_pm_key"
            },
            "profilePins": {}
        });
        let remote_enc = encrypt_v1(&remote_secrets.to_string(), &enc_key).unwrap();
        let remote_row = json!([{
            "section": "secrets",
            "encrypted": true,
            "payload": remote_enc,
            "revision": 2
        }]);

        let patch_attempts = Arc::new(StdMutex::new(0usize));
        let pa_srv = patch_attempts.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 16384];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let resp_body = if first_line.starts_with("PATCH ") {
                    let attempt = {
                        let mut c = pa_srv.lock().unwrap();
                        *c += 1;
                        *c
                    };
                    if attempt == 1 {
                        // First PATCH conflicts (empty array)
                        "[]".to_string()
                    } else {
                        // Hold retry PATCH slightly so concurrent save lands before commit phase
                        tokio::time::sleep(Duration::from_millis(150)).await;
                        serde_json::to_string(&json!([{"revision": 3}])).unwrap()
                    }
                } else {
                    // GET returns conflicting remote row rev 2
                    serde_json::to_string(&remote_row).unwrap()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let state_lock = Arc::new(AsyncMutex::new(()));
        let lock_concurrent = state_lock.clone();
        let dir_concurrent = dir.clone();

        // Concurrent save of REAL_DEBRID while push network phase is in flight
        let concurrent_task = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let _guard = lock_concurrent.lock().await;
            debrid::store_validated_key(&dir_concurrent, DebridServiceType::RealDebrid, "local_rd_concurrent")
                .unwrap();
            mark_debrid_service_dirty(&dir_concurrent, DebridServiceType::RealDebrid);
        });

        let path_r = disk_state_path.clone();
        let path_w = disk_state_path.clone();
        let client = Client::new();
        let _outcome = push_pending_sections_locked(
            &format!("http://{addr}"),
            &client,
            &dir,
            &state_lock,
            move || serde_json::from_str(&fs::read_to_string(&path_r).unwrap()).unwrap(),
            move |st| {
                fs::write(&path_w, serde_json::to_string(st).unwrap()).map_err(|e| e.to_string())
            },
        )
        .await
        .expect("push with conflict retry should succeed");

        concurrent_task.await.unwrap();

        let final_keys = debrid::load_all_keys(&dir);
        assert_eq!(
            final_keys.get(&DebridServiceType::RealDebrid).map(String::as_str),
            Some("local_rd_concurrent"),
            "concurrently saved dirty REAL_DEBRID key must not be overwritten by conflicting remote row"
        );
        assert_eq!(
            final_keys.get(&DebridServiceType::Premiumize).map(String::as_str),
            Some("remote_pm_key"),
            "non-dirty PREMIUMIZE key from conflicting remote row must be mirrored locally after commit"
        );
        assert_eq!(
            final_keys.get(&DebridServiceType::TorBox).map(String::as_str),
            Some("local_tb_key")
        );
        let final_meta = load_sync_meta(&dir);
        assert!(final_meta.dirty_debrid_services.contains_key("REAL_DEBRID"));
        assert!(!final_meta.dirty_debrid_services.contains_key("TORBOX"));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    fn sample_server(id: &str, name: &str, stype: MediaServerType, base_url: &str, token: &str) -> MediaServerConfig {
        MediaServerConfig {
            id: id.to_string(),
            name: name.to_string(),
            server_type: stype,
            base_url: base_url.to_string(),
            username: "demo".to_string(),
            user_id: "uid1".to_string(),
            password: String::new(),
            token: token.to_string(),
            enabled: true,
        }
    }

    #[test]
    fn step8_upgrade_pin_push_keeps_remote_servers_byte_for_byte() {
        let salt = [0x92u8; 16];
        let pin_hash = pin::hash_pin_with_salt("2468", &salt, pin::ITERATIONS).unwrap();
        let mut state = DesktopState::default();
        state.profiles[0].pin_code = Some(pin_hash.clone());

        let remote_secrets = json!({
            "formatVersion": 1,
            "servers": [
                {
                    "id": "srv-a",
                    "name": "Home JF",
                    "type": "JELLYFIN",
                    "baseUrl": "http://192.168.1.10:8096",
                    "username": "demo",
                    "userId": "u1",
                    "password": "",
                    "token": "tok_a",
                    "enabled": true,
                    "extraUnknownField": "keep_me"
                }
            ],
            "profilePins": {}
        });

        let rebuilt = build_secrets_payload_full(
            &state,
            Some(&remote_secrets),
            &HashMap::new(),
            &HashMap::new(),
            &[], // empty local servers.dpapi on upgrade
            &HashMap::new(), // no dirty servers
        );
        assert_eq!(rebuilt["servers"], remote_secrets["servers"]);
        assert_eq!(rebuilt["profilePins"]["main"], pin_hash);
    }

    #[test]
    fn step8_dirty_server_edit_and_delete_touches_only_dirty_entries() {
        let state = DesktopState::default();
        let remote_secrets = json!({
            "formatVersion": 1,
            "servers": [
                {
                    "id": "srv-keep",
                    "name": "Untouched",
                    "type": "PLEX",
                    "baseUrl": "http://192.168.1.11:32400",
                    "username": "",
                    "userId": "",
                    "password": "",
                    "token": "tok_keep",
                    "enabled": true,
                    "customTag": 42
                },
                {
                    "id": "srv-edit",
                    "name": "Old Name",
                    "type": "JELLYFIN",
                    "baseUrl": "http://192.168.1.10:8096",
                    "username": "demo",
                    "userId": "u1",
                    "password": "",
                    "token": "tok_old",
                    "enabled": true
                },
                {
                    "id": "srv-del",
                    "name": "To Delete",
                    "type": "WEBDAV",
                    "baseUrl": "http://192.168.1.12/dav",
                    "username": "demo",
                    "userId": "",
                    "password": "pw",
                    "token": "",
                    "enabled": true
                }
            ],
            "profilePins": {}
        });

        let local_servers = vec![
            sample_server("srv-edit", "New Name", MediaServerType::Jellyfin, "http://192.168.1.10:8096", "tok_new"),
            sample_server("srv-added", "Added", MediaServerType::Emby, "http://192.168.1.13:8096", "tok_add"),
        ];
        let mut dirty = HashMap::new();
        dirty.insert("srv-edit".to_string(), 100);
        dirty.insert("srv-del".to_string(), 101);
        dirty.insert("srv-added".to_string(), 102);

        let rebuilt = build_secrets_payload_full(
            &state,
            Some(&remote_secrets),
            &HashMap::new(),
            &HashMap::new(),
            &local_servers,
            &dirty,
        );
        let arr = rebuilt["servers"].as_array().unwrap();
        assert_eq!(arr.len(), 3);
        // Untouched entry preserved byte-for-byte including customTag
        assert_eq!(arr[0], remote_secrets["servers"][0]);
        assert_eq!(arr[1]["id"], "srv-edit");
        assert_eq!(arr[1]["name"], "New Name");
        assert_eq!(arr[1]["token"], "tok_new");
        assert_eq!(arr[2]["id"], "srv-added");
        assert!(arr.iter().all(|s| s["id"] != "srv-del"));
    }

    #[test]
    fn step8_pull_servers_skips_dirty_ids_and_removes_missing_non_dirty() {
        let dir = temp_dir("step8_pull_servers");
        let local = vec![
            sample_server("srv-dirty", "Local Dirty", MediaServerType::Jellyfin, "http://192.168.1.10:8096", "tok_local"),
            sample_server("srv-stale", "Removed On TV", MediaServerType::Plex, "http://192.168.1.11:32400", "tok_stale"),
        ];
        servers::save_all_servers(&dir, &local).unwrap();

        let remote_secrets = json!({
            "formatVersion": 1,
            "servers": [
                {
                    "id": "srv-dirty",
                    "name": "Remote Stale",
                    "type": "JELLYFIN",
                    "baseUrl": "http://192.168.1.10:8096",
                    "username": "demo",
                    "userId": "u1",
                    "password": "",
                    "token": "tok_remote",
                    "enabled": true
                },
                {
                    "id": "srv-from-tv",
                    "name": "TV Server",
                    "type": "EMBY",
                    "baseUrl": "http://192.168.1.15:8096",
                    "username": "demo",
                    "userId": "u2",
                    "password": "",
                    "token": "tok_tv",
                    "enabled": true
                }
            ]
        });

        let mut dirty = HashMap::new();
        dirty.insert("srv-dirty".to_string(), 1_750_000_000_000);
        apply_remote_servers_from_secrets(&dir, &remote_secrets, &dirty);

        let after = servers::load_all_servers(&dir);
        assert_eq!(after.len(), 2);
        let d = after.iter().find(|s| s.id == "srv-dirty").unwrap();
        assert_eq!(d.name, "Local Dirty");
        assert_eq!(d.token, "tok_local");
        assert!(after.iter().any(|s| s.id == "srv-from-tv" && s.token == "tok_tv"));
        assert!(!after.iter().any(|s| s.id == "srv-stale"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn step8_server_push_blocked_without_secrets_pulled_or_rev_zero() {
        let dir = temp_dir("step8_blocked");
        let enc_key = [81u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        servers::save_all_servers(
            &dir,
            &[sample_server("s1", "JF", MediaServerType::Jellyfin, "http://192.168.1.10:8096", "tok1")],
        )
        .unwrap();

        let mut state = DesktopState::default();
        let mut meta = load_sync_meta(&dir);
        meta.dirty_server_ids.insert("s1".to_string(), 1_750_000_000_100);
        let client = Client::new();
        let mut sess = session.clone();

        let r1 = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_200,
        )
        .await
        .expect("blocked cleanly");
        assert!(!r1.pushed);
        assert!(meta.dirty_server_ids.contains_key("s1"));

        meta.secrets_pulled = true;
        meta.revisions.insert("secrets".to_string(), 0);
        let r2 = push_section_with_conflict_retry(
            "http://127.0.0.1:1",
            &client,
            &dir,
            &mut sess,
            &enc_key,
            "secrets",
            true,
            &mut state,
            &mut meta,
            1_750_000_000_300,
        )
        .await
        .expect("blocked on rev 0");
        assert!(!r2.pushed);
        assert!(meta.dirty_server_ids.contains_key("s1"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn step8_concurrent_server_save_during_push_conflict_kept_and_remote_mirrored() {
        let dir = temp_dir("step8_conflict_server");
        let enc_key = [83u8; 32];
        let session = make_test_session(&enc_key);
        save_session(&dir, &session).unwrap();

        let disk_state_path = dir.join("desktop_state.json");
        let initial = DesktopState::default();
        fs::write(&disk_state_path, serde_json::to_string(&initial).unwrap()).unwrap();

        // Local has s-push marked dirty before push starts
        servers::save_all_servers(
            &dir,
            &[sample_server("s-push", "Local Push", MediaServerType::Jellyfin, "http://192.168.1.10:8096", "tok_push")],
        )
        .unwrap();

        let remote_v1 = json!({
            "formatVersion": 1,
            "debrid": {},
            "servers": [],
            "profilePins": {}
        });
        let remote_v2_conflict = json!({
            "formatVersion": 1,
            "debrid": {},
            "servers": [
                {
                    "id": "s-tv",
                    "name": "TV Plex",
                    "type": "PLEX",
                    "baseUrl": "http://192.168.1.20:32400",
                    "username": "",
                    "userId": "",
                    "password": "",
                    "token": "tok_tv_plex",
                    "enabled": true
                }
            ],
            "profilePins": {}
        });
        let remote_v2_cipher = encrypt_v1(&remote_v2_conflict.to_string(), &enc_key).unwrap();

        let mut meta = load_sync_meta(&dir);
        meta.sync_user_id = session.user_id.clone();
        meta.key_fingerprint = key_fingerprint(&enc_key);
        meta.secrets_pulled = true;
        meta.revisions.insert("secrets".to_string(), 1);
        meta.hashes.insert("secrets".to_string(), hash_json(&remote_v1));
        meta.raw_sections.insert("secrets".to_string(), remote_v1);
        meta.dirty_server_ids.insert("s-push".to_string(), 1_700_000_000_000);
        for &(sec, _) in ACTIVE_SECTIONS {
            if sec != "secrets" {
                if let Some(p) = build_section_payload(sec, &initial, &meta, 1_700_000_000_000) {
                    meta.hashes.insert(sec.to_string(), hash_json(&p));
                }
            }
        }
        save_sync_meta(&dir, &meta).unwrap();

        let rpc_calls = Arc::new(StdMutex::new(0usize));
        let (tx_conflict, rx_conflict) = tokio::sync::oneshot::channel::<()>();
        let tx_cell = Arc::new(StdMutex::new(Some(tx_conflict)));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let rpc_calls_srv = rpc_calls.clone();
        let tx_srv = tx_cell.clone();
        let v2_cipher_srv = remote_v2_cipher.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { break };
                let rpc_c = rpc_calls_srv.clone();
                let tx_c = tx_srv.clone();
                let v2_c = v2_cipher_srv.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 32768];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let body = if first_line.starts_with("PATCH ") {
                        let c = {
                            let mut g = rpc_c.lock().unwrap();
                            *g += 1;
                            *g
                        };
                        if c == 1 {
                            "[]".to_string()
                        } else {
                            tokio::time::sleep(Duration::from_millis(120)).await;
                            json!([{"revision": 3}]).to_string()
                        }
                    } else if first_line.starts_with("GET ") {
                        if let Some(tx) = tx_c.lock().unwrap().take() {
                            let _ = tx.send(());
                        }
                        json!([{
                            "section": "secrets",
                            "payload": v2_c,
                            "encrypted": true,
                            "revision": 2
                        }])
                        .to_string()
                    } else {
                        "[]".to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let lock = Arc::new(AsyncMutex::new(()));
        let dir_conc = dir.clone();
        let lock_conc = lock.clone();
        let concurrent_task = tokio::spawn(async move {
            let _ = rx_conflict.await;
            let _g = lock_conc.lock().await;
            let mut all = servers::load_all_servers(&dir_conc);
            all.push(sample_server("s-concurrent", "Added Mid-Push", MediaServerType::WebDav, "http://192.168.1.30/dav", "tok_conc"));
            servers::save_all_servers(&dir_conc, &all).unwrap();
            mark_server_dirty(&dir_conc, "s-concurrent");
        });

        let client = Client::new();
        let disk_read_path = disk_state_path.clone();
        let disk_write_path = disk_state_path.clone();
        let _outcome = push_pending_sections_locked(
            &format!("http://{addr}"),
            &client,
            &dir,
            &lock,
            move || {
                fs::read_to_string(&disk_read_path)
                    .ok()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default()
            },
            move |st| {
                fs::write(&disk_write_path, serde_json::to_string(st).unwrap())
                    .map_err(|e| e.to_string())
            },
        )
        .await
        .expect("push with conflict retry should succeed");

        concurrent_task.await.unwrap();

        let final_servers = servers::load_all_servers(&dir);
        assert!(final_servers.iter().any(|s| s.id == "s-concurrent" && s.token == "tok_conc"));
        assert!(final_servers.iter().any(|s| s.id == "s-tv" && s.token == "tok_tv_plex"));
        assert!(final_servers.iter().any(|s| s.id == "s-push" && s.token == "tok_push"));
        let final_meta = load_sync_meta(&dir);
        assert!(final_meta.dirty_server_ids.contains_key("s-concurrent"));
        assert!(!final_meta.dirty_server_ids.contains_key("s-push"));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn step8_synced_favorites_and_progress_never_hold_quernsrv_urls() {
        let mut state = DesktopState::default();
        state.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "srv:s1:item1".to_string(),
            title: "Local Movie".to_string(),
            media_type: "movie".to_string(),
            poster_url: Some("quernsrv://img/s1/Items/item1/Images/Primary".to_string()),
            backdrop_url: Some("http://quernsrv.localhost/img/s1/Items/item1/Images/Backdrop".to_string()),
            year: Some("2024".to_string()),
            rating: None,
            updated_at: 1000,
        });
        state.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt0000001".to_string(),
            title: "Public Movie".to_string(),
            media_type: "movie".to_string(),
            poster_url: Some("https://example.invalid/poster.jpg".to_string()),
            backdrop_url: None,
            year: Some("2024".to_string()),
            rating: None,
            updated_at: 1001,
        });
        state.progress.push(WatchProgressItem {
            profile_id: "main".to_string(),
            content_id: "srv:s1:item1".to_string(),
            title: "Local Movie".to_string(),
            media_type: "movie".to_string(),
            poster_url: Some("quernsrv://img/s1/Items/item1/Images/Primary".to_string()),
            backdrop_url: Some("quernsrv://img/s1/Items/item1/Images/Backdrop".to_string()),
            position_ms: 5000,
            duration_ms: 100000,
            episode_id: None,
            episode_label: None,
            updated_at: 1000,
        });

        let meta = SyncMeta::default();
        let fav_payload = build_favorites_payload(&state, &meta, None, 2000);
        let prog_payload = build_progress_payload(&state, &meta, None, 2000);

        let fav_items = fav_payload["items"].as_array().unwrap();
        let srv_fav = fav_items.iter().find(|i| i["contentId"] == "srv:s1:item1").unwrap();
        assert!(srv_fav["posterUrl"].is_null());
        assert!(srv_fav["backdropUrl"].is_null());
        let pub_fav = fav_items.iter().find(|i| i["contentId"] == "tt0000001").unwrap();
        assert_eq!(pub_fav["posterUrl"], "https://example.invalid/poster.jpg");

        let prog_items = prog_payload["items"].as_array().unwrap();
        assert!(prog_items[0]["posterUrl"].is_null());
        assert!(prog_items[0]["backdropUrl"].is_null());
        let fav_json = fav_payload.to_string();
        let prog_json = prog_payload.to_string();
        assert!(!fav_json.contains("quernsrv://"));
        assert!(!fav_json.contains("quernsrv.localhost"));
        assert!(!prog_json.contains("quernsrv://"));
        assert!(!prog_json.contains("quernsrv.localhost"));
    }

    #[test]
    fn step12_local_codec_memory_and_series_prefs_never_appear_in_any_sync_payload() {
        let mut state = DesktopState::default();
        state.codec_memory.insert(
            "DV".to_string(),
            crate::CodecStat {
                successes: 0,
                failures: 3,
                last_updated_at: 1000,
            },
        );
        state.series_preferences.insert(
            "main::tt0000001".to_string(),
            crate::SeriesPreference {
                audio_language: Some("eng".to_string()),
                audio_label: Some("English".to_string()),
                subtitle_language: Some("ara".to_string()),
                subtitle_label: Some("Arabic".to_string()),
                subtitles_disabled: Some(false),
                preferred_addon_id: Some("demo.addon".to_string()),
                updated_at: 2000,
            },
        );

        let meta = SyncMeta::default();
        for &(sec, _) in ACTIVE_SECTIONS {
            if let Some(payload) = build_section_payload(sec, &state, &meta, 3000) {
                let s = payload.to_string();
                assert!(!s.contains("codecMemory"), "section {sec} leaked codecMemory");
                assert!(!s.contains("seriesPreferences"), "section {sec} leaked seriesPreferences");
                assert!(!s.contains("main::tt0000001"), "section {sec} leaked series key");
                assert!(!s.contains("demo.addon"), "section {sec} leaked preferredAddonId");
            }
        }
    }

    #[tokio::test]
    async fn s4_push_pauses_while_needs_reauth_and_keeps_dirty_maps() {
        let dir = temp_dir("s4_pause_reauth");
        let enc_key = [91u8; 32];
        let mut sess = make_test_session(&enc_key);
        sess.needs_reauth = true;
        save_session(&dir, &sess).unwrap();

        let mut meta = load_sync_meta(&dir);
        meta.dirty_pin_profiles.insert("main".to_string(), 1_750_000_000_000);
        save_sync_meta(&dir, &meta).unwrap();

        let lock = AsyncMutex::new(());
        let outcome = push_pending_sections_locked(
            "http://127.0.0.1:1",
            &Client::new(),
            &dir,
            &lock,
            DesktopState::default,
            |_| Ok(()),
        )
        .await
        .expect("should pause cleanly without error");
        assert!(!outcome.state_changed);
        assert!(outcome.session.needs_reauth);
        assert!(!outcome.section_errors.is_empty());

        let after_meta = load_sync_meta(&dir);
        assert!(after_meta.dirty_pin_profiles.contains_key("main"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn r2_sign_out_while_needs_reauth_makes_no_push_request() {
        let dir = temp_dir("r2_signout_reauth");
        let enc_key = [7u8; 32];
        let mut sess = make_test_session(&enc_key);
        sess.needs_reauth = true;
        save_session(&dir, &sess).unwrap();

        let mut meta = SyncMeta::default();
        meta.device_id = "pcdevicekeep".to_string();
        meta.dirty_pin_profiles.insert("main".to_string(), 123);
        save_sync_meta(&dir, &meta).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let hits = Arc::new(StdMutex::new(0usize));
        let hits_bg = hits.clone();
        let srv = tokio::spawn(async move {
            loop {
                if let Ok((mut sock, _)) = listener.accept().await {
                    *hits_bg.lock().unwrap() += 1;
                    let mut buf = [0u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]")
                        .await;
                }
            }
        });

        let state_lock = AsyncMutex::new(());
        sign_out_with_flush_at(
            &base_url,
            &Client::new(),
            &dir,
            &state_lock,
            DesktopState::default,
            false,
        )
        .await
        .expect("sign out succeeds without flushing");

        assert_eq!(
            *hits.lock().unwrap(),
            0,
            "must make zero push/logout requests while needs_reauth"
        );
        assert!(load_session(&dir).is_none(), "session must be cleared");
        assert_eq!(load_sync_meta(&dir).device_id, "pcdevicekeep");

        srv.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn t2_from_stored_theme_and_migrate_background_key_match_android() {
        // Current 6 presets without explicit accent
        for preset in ["RUBY", "AMETHYST", "AURORA", "AMBER", "EMERALD", "ROSE_GOLD"] {
            assert_eq!(from_stored_theme(Some(preset), None), Some(preset));
            assert_eq!(
                from_stored_theme(Some(&preset.to_lowercase()), Some("THEME_DEFAULT")),
                Some(preset)
            );
        }
        // AURORA & EMERALD with explicit accent let accent win (exact Android rule)
        assert_eq!(from_stored_theme(Some("AURORA"), Some("EMERALD")), Some("EMERALD"));
        assert_eq!(from_stored_theme(Some("EMERALD"), Some("CRIMSON")), Some("RUBY"));
        assert_eq!(from_stored_theme(Some("EMERALD"), Some("OCEAN_BLUE")), Some("AURORA"));
        assert_eq!(from_stored_theme(Some("AURORA"), Some("AMBER_GOLD")), Some("AMBER"));
        assert_eq!(from_stored_theme(Some("AURORA"), Some("ICE_GRAY")), Some("AMETHYST"));
        // Non-AURORA/EMERALD current preset ignores explicit accent
        assert_eq!(from_stored_theme(Some("RUBY"), Some("OCEAN_BLUE")), Some("RUBY"));
        assert_eq!(from_stored_theme(Some("ROSE_GOLD"), Some("CRIMSON")), Some("ROSE_GOLD"));
        // Retired names
        assert_eq!(from_stored_theme(Some("ONYX"), None), Some("RUBY"));
        assert_eq!(from_stored_theme(Some("GLOSSY_BLACK"), None), Some("RUBY"));
        assert_eq!(from_stored_theme(Some("SLATE"), None), Some("AURORA"));
        assert_eq!(from_stored_theme(Some("SAPPHIRE"), None), Some("AURORA"));
        assert_eq!(from_stored_theme(Some("LIGHT_DARK_BLUE"), None), Some("AURORA"));
        assert_eq!(from_stored_theme(Some("MIDNIGHT_CONSOLE"), None), Some("AURORA"));
        assert_eq!(from_stored_theme(Some("SILVER"), None), Some("AMETHYST"));
        assert_eq!(from_stored_theme(Some("LIGHT_GRAY"), None), Some("AMETHYST"));
        assert_eq!(from_stored_theme(Some("OBSIDIAN_VIOLET"), None), Some("AMETHYST"));
        assert_eq!(from_stored_theme(Some("SUNSET"), None), Some("AMBER"));
        assert_eq!(from_stored_theme(Some("EMBER"), None), Some("AMBER"));
        assert_eq!(from_stored_theme(Some("AMBER_GOLD"), None), Some("AMBER"));
        assert_eq!(from_stored_theme(Some("ROSEGOLD"), None), Some("ROSE_GOLD"));
        assert_eq!(from_stored_theme(Some("ONYX"), Some("EMBER_ORANGE")), Some("AMBER"));
        assert_eq!(from_stored_theme(Some("UNKNOWN"), None), None);
        assert_eq!(resolve_theme_preset(Some("UNKNOWN"), None), "RUBY");

        // migrateBackgroundKey
        assert_eq!(migrate_background_key(Some("crystal_onyx")).as_deref(), Some("crystal_ruby"));
        assert_eq!(migrate_background_key(Some("crystal_slate")).as_deref(), Some("crystal_aurora"));
        assert_eq!(migrate_background_key(Some("crystal_silver")).as_deref(), Some("crystal_amethyst"));
        assert_eq!(migrate_background_key(Some("crystal_sapphire")).as_deref(), Some("crystal_aurora"));
        assert_eq!(migrate_background_key(Some("crystal_emerald")).as_deref(), Some("crystal_emerald"));
        assert_eq!(migrate_background_key(Some("midnight")).as_deref(), Some("midnight"));
        assert_eq!(
            migrate_background_key(Some("https://example.invalid/bg.jpg")).as_deref(),
            Some("https://example.invalid/bg.jpg")
        );
        assert_eq!(migrate_background_key(None), None);
    }

    #[tokio::test]
    async fn t3_theme_conversion_causes_no_push_and_real_edit_still_pushes() {
        let dir = temp_dir("t3_theme_conv");
        let enc_key = [13u8; 32];
        let sess = make_test_session(&enc_key);
        save_session(&dir, &sess).unwrap();

        // Pre-conversion state on disk (v1.15-era SAPPHIRE + crystal_sapphire)
        let mut old_state = DesktopState::default();
        old_state.language = "en".to_string();
        old_state.theme = "SAPPHIRE".to_string();
        old_state.profiles[0].background_key = Some("crystal_sapphire".to_string());

        let mut meta = SyncMeta::default();
        meta.device_id = "pcdeviceconv".to_string();
        meta.sync_user_id = sess.user_id.clone();
        meta.last_synced_theme = Some("SAPPHIRE".to_string());
        meta.last_synced_language = Some("en".to_string());

        let old_settings = json!({
            "formatVersion": 1,
            "values": { "language": "ENGLISH", "theme": "SAPPHIRE" }
        });
        let old_profiles = build_profiles_payload(&old_state, None);
        // Hash every other section as already synced so only settings/profiles are under test
        for &(sec, _) in ACTIVE_SECTIONS {
            match sec {
                "settings" => {
                    meta.revisions.insert(sec.to_string(), 2);
                    meta.raw_sections.insert(sec.to_string(), old_settings.clone());
                    meta.hashes.insert(sec.to_string(), hash_json(&old_settings));
                }
                "profiles" => {
                    meta.revisions.insert(sec.to_string(), 2);
                    meta.raw_sections.insert(sec.to_string(), old_profiles.clone());
                    meta.hashes.insert(sec.to_string(), hash_json(&old_profiles));
                }
                "secrets" => {}
                _ => {
                    let p = build_section_payload(sec, &old_state, &meta, 1_750_000_000_000).unwrap();
                    meta.revisions.insert(sec.to_string(), 1);
                    meta.raw_sections.insert(sec.to_string(), p.clone());
                    meta.hashes.insert(sec.to_string(), hash_json(&p));
                }
            }
        }
        save_sync_meta(&dir, &meta).unwrap();

        // Simulate loading & converting
        let mut converted = old_state.clone();
        converted.theme = resolve_theme_preset(Some(&old_state.theme), None);
        converted.profiles[0].background_key =
            migrate_background_key(old_state.profiles[0].background_key.as_deref());
        let conv = detect_theme_conversion(
            Some(&old_state.theme),
            &old_state.profiles,
            &converted,
        )
        .expect("conversion detected");
        assert_eq!(conv.converted_state.theme, "AURORA");
        assert_eq!(
            conv.converted_state.profiles[0].background_key.as_deref(),
            Some("crystal_aurora")
        );

        let rebased = adopt_theme_conversion(&dir, &conv).expect("adopt ok");
        assert_eq!(rebased, 2, "settings and profiles hashes should rebase");

        // Fake server counting any upload requests
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let uploads = Arc::new(StdMutex::new(Vec::<String>::new()));
        let uploads_bg = uploads.clone();
        let srv = tokio::spawn(async move {
            loop {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    uploads_bg.lock().unwrap().push(req);
                    let body = r#"[{"revision":3}]"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            }
        });

        let lock = AsyncMutex::new(());
        // 1) Push right after conversion MUST make zero upload requests
        let res1 = push_pending_sections_locked(
            &base_url,
            &Client::new(),
            &dir,
            &lock,
            || converted.clone(),
            |_| Ok(()),
        )
        .await
        .expect("push ok");
        assert!(!res1.state_changed);
        assert_eq!(
            uploads.lock().unwrap().len(),
            0,
            "conversion alone must never trigger an upload"
        );

        // 2) Real edit AFTER conversion MUST still push
        let mut edited = converted.clone();
        edited.theme = "AMETHYST".to_string();
        let _ = push_pending_sections_locked(
            &base_url,
            &Client::new(),
            &dir,
            &lock,
            || edited.clone(),
            |_| Ok(()),
        )
        .await
        .expect("push after edit ok");
        assert!(
            uploads.lock().unwrap().len() >= 1,
            "real edit after conversion must still upload"
        );

        // 3) Unsaved edit BEFORE conversion keeps its original hash (never rebased)
        let mut meta2 = load_sync_meta(&dir);
        meta2.hashes.insert("settings".to_string(), "deadbeef_unsaved_edit".to_string());
        save_sync_meta(&dir, &meta2).unwrap();
        let rebased2 = adopt_theme_conversion(&dir, &conv).expect("adopt ok");
        assert_eq!(rebased2, 0, "unsaved edit hash must not be rebased");
        assert_eq!(
            load_sync_meta(&dir).hashes.get("settings").map(|s| s.as_str()),
            Some("deadbeef_unsaved_edit")
        );

        srv.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn part_a_proven_key_change_recovers_from_local_data_and_exact_revision() {
        let old_key = [1u8; 32];
        let new_key = [2u8; 32];
        let old_fp = key_fingerprint(&old_key);
        let new_fp = key_fingerprint(&new_key);
        let old_ct_addons = encrypt_v1(r#"{"formatVersion":1,"addons":[]}"#, &old_key).unwrap();
        let old_ct_progress = encrypt_v1(r#"{"formatVersion":1,"items":[]}"#, &old_key).unwrap();

        let rows = vec![
            // Local has live addon data -> auto-recovers even without matching revision
            RecoveryRemoteRow {
                section: "addons".to_string(),
                revision: 7,
                encrypted: true,
                payload: Some(old_ct_addons),
                updated_at_ms: 1000,
            },
            // Local progress is empty, BUT local synced exact revision 5 -> auto-recovers!
            RecoveryRemoteRow {
                section: "progress".to_string(),
                revision: 5,
                encrypted: true,
                payload: Some(old_ct_progress),
                updated_at_ms: 1000,
            },
        ];

        let mut replaced: Vec<String> = Vec::new();
        let out = reconcile_private_rows(
            &rows,
            &new_key,
            &old_fp,
            2000,
            false,
            |sec| if sec == "progress" { 5 } else { 0 },
            false,
            1,
            None,
            |sec| {
                if sec == "addons" {
                    json!({ "formatVersion": 1, "addons": [{ "manifestUrl": "https://example.com/manifest.json", "name": "Demo", "enabled": true, "order": 0 }] })
                } else {
                    json!({ "formatVersion": 1, "items": [] })
                }
            },
            |_row, _val| async { Ok(()) },
            |row, _copy| {
                replaced.push(row.section.clone());
                async { Ok(()) }
            },
        )
        .await
        .expect("reconcile ok");

        assert_eq!(
            out,
            ReconcileOutcome::Complete {
                new_fingerprint: new_fp
            }
        );
        assert_eq!(replaced, vec!["addons".to_string(), "progress".to_string()]);
    }

    #[tokio::test]
    async fn part_a_unproven_change_offers_start_fresh_and_newer_or_undated_blocks() {
        let old_key = [3u8; 32];
        let new_key = [4u8; 32];
        let old_ct = encrypt_v1(r#"{"formatVersion":1,"addons":[]}"#, &old_key).unwrap();

        // 1) Empty previous_fp (unproven change) with older row -> NeedsFreshStart (never overwrites)
        let older_rows = vec![RecoveryRemoteRow {
            section: "addons".to_string(),
            revision: 4,
            encrypted: true,
            payload: Some(old_ct.clone()),
            updated_at_ms: 1000,
        }];
        let mut replaced_count = 0usize;
        let out1 = reconcile_private_rows(
            &older_rows,
            &new_key,
            "",
            2000,
            false,
            |_| 0,
            false,
            9,
            None,
            |_| json!({ "formatVersion": 1, "addons": [] }),
            |_, _| async { Ok(()) },
            |_, _| {
                replaced_count += 1;
                async { Ok(()) }
            },
        )
        .await
        .expect("reconcile ok");
        assert_eq!(replaced_count, 0);
        let offer = match out1 {
            ReconcileOutcome::NeedsFreshStart { offer } => offer,
            other => panic!("expected NeedsFreshStart, got {other:?}"),
        };
        assert_eq!(offer.generation, 9);
        assert_eq!(offer.revisions.get("addons"), Some(&4));

        // 2) Confirming with matching (generation, revisions) allows explicit Start Fresh replacement
        let mut confirmed_replaced = 0usize;
        let out2 = reconcile_private_rows(
            &older_rows,
            &new_key,
            "",
            2000,
            false,
            |_| 0,
            false,
            9,
            Some(&offer),
            |_| json!({ "formatVersion": 1, "addons": [] }),
            |_, _| async { Ok(()) },
            |_, _| {
                confirmed_replaced += 1;
                async { Ok(()) }
            },
        )
        .await
        .expect("confirmed reconcile ok");
        assert_eq!(confirmed_replaced, 1);
        assert_eq!(
            out2,
            ReconcileOutcome::Complete {
                new_fingerprint: key_fingerprint(&new_key)
            }
        );

        // 3) Newer row (updated_at_ms >= signed_in_at_ms) -> BlockedNewerOrUndated, NO offer
        let newer_rows = vec![RecoveryRemoteRow {
            section: "addons".to_string(),
            revision: 4,
            encrypted: true,
            payload: Some(old_ct.clone()),
            updated_at_ms: 2000,
        }];
        let out3 = reconcile_private_rows(
            &newer_rows,
            &new_key,
            &key_fingerprint(&old_key),
            2000,
            false,
            |_| 4,
            false,
            9,
            Some(&offer),
            |_| json!({ "formatVersion": 1, "addons": [] }),
            |_, _| async { Ok(()) },
            |_, _| async { panic!("must never replace newer row") },
        )
        .await
        .expect("blocked ok");
        assert_eq!(out3, ReconcileOutcome::BlockedNewerOrUndated);

        // 4) Undated row (updated_at_ms == 0) -> BlockedNewerOrUndated
        let undated_rows = vec![RecoveryRemoteRow {
            section: "addons".to_string(),
            revision: 4,
            encrypted: true,
            payload: Some(old_ct),
            updated_at_ms: 0,
        }];
        let out4 = reconcile_private_rows(
            &undated_rows,
            &new_key,
            &key_fingerprint(&old_key),
            2000,
            false,
            |_| 4,
            false,
            9,
            None,
            |_| json!({ "formatVersion": 1, "addons": [] }),
            |_, _| async { Ok(()) },
            |_, _| async { panic!("must never replace undated row") },
        )
        .await
        .expect("blocked ok");
        assert_eq!(out4, ReconcileOutcome::BlockedNewerOrUndated);
    }

    #[tokio::test]
    async fn part_a_cas_conflict_returns_conflict_without_checkpointing() {
        let old_key = [5u8; 32];
        let new_key = [6u8; 32];
        let old_ct = encrypt_v1(r#"{"formatVersion":1,"addons":[]}"#, &old_key).unwrap();
        let rows = vec![RecoveryRemoteRow {
            section: "addons".to_string(),
            revision: 3,
            encrypted: true,
            payload: Some(old_ct),
            updated_at_ms: 1000,
        }];
        let res = reconcile_private_rows(
            &rows,
            &new_key,
            &key_fingerprint(&old_key),
            2000,
            false,
            |_| 3,
            false,
            1,
            None,
            |_| json!({ "formatVersion": 1, "addons": [] }),
            |_, _| async { Ok(()) },
            |_, _| async { Err(ReconcileError::Conflict) },
        )
        .await;
        assert!(matches!(res, Err(ReconcileError::Conflict)));
    }

    #[test]
    fn part_a_no_push_before_verification_gate() {
        let key_a = [7u8; 32];
        let fp_a = key_fingerprint(&key_a);
        assert!(password_recovery_needs_verification(&key_a, "", false, false));
        assert!(password_recovery_needs_verification(&key_a, "wrong", false, false));
        assert!(password_recovery_needs_verification(&key_a, &fp_a, true, false));
        assert!(password_recovery_needs_verification(&key_a, &fp_a, false, true));
        assert!(!password_recovery_needs_verification(&key_a, &fp_a, false, false));
    }
}
