use crate::account::load_session;
use crate::addons::{fetch_manifest_with_client, InstalledAddon};
use crate::crypto::{aes_gcm_decrypt_with_aad, aes_gcm_encrypt_with_aad, pbkdf2_sha256_bytes};
use crate::debrid::{self, DebridServiceType};
use crate::pin;
use crate::plugins::{PluginItem, PluginRepository};
use crate::servers::{self, MediaServerConfig, MediaServerType};
use crate::sync::{
    build_section_payload_with_secrets, from_stored_theme, load_sync_meta, migrate_background_key,
    save_sync_meta, ItemTombstone, PluginTombstone, SyncMeta, TOMBSTONE_TTL_MS,
};
use crate::tmdb;
use crate::{DesktopState, FavoriteItem, HomeCollection, UserProfile, WatchProgressItem};
use base64::engine::general_purpose::STANDARD as B64_STD;
use base64::Engine;
use futures::stream::{self, StreamExt};
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

pub const BACKUP_LIMIT: usize = 20 * 1024 * 1024;
const KDF_NAME: &str = "PBKDF2-HMAC-SHA256";
const KDF_ROUNDS: u32 = 210_000;
const AAD_SECTIONS: &[u8] = b"quern-backup:1:sections";
const AAD_SECRETS: &[u8] = b"quern-backup:1:secrets";
const MAX_UNLOCK_FAILURES: u32 = 5;
const LOCKOUT_SECS: u64 = 30;

const PUBLIC_SECTION_KEYS: &[&str] = &[
    "settings",
    "settings_tv",
    "settings_phone",
    "settings_desktop",
    "profiles",
    "addons",
    "collections",
    "plugins",
    "favorites",
    "progress",
    "servers",
];

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Formats `quern-backup-YYYY-MM-DD.json` in UTC without pulling in `chrono`.
pub fn backup_filename(now_epoch_ms: u64) -> String {
    let days = (now_epoch_ms / 86_400_000) as i64;
    // Howard Hinnant civil_from_days
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("quern-backup-{year:04}-{m:02}-{d:02}.json")
}

/// Process-wide brute-force throttle matching Android `BackupAttempts`:
/// 5 consecutive failed unlock attempts lock decryption for 30 seconds.
pub struct BackupAttempts {
    failures: u32,
    locked_until: Option<Instant>,
}

impl Default for BackupAttempts {
    fn default() -> Self {
        Self {
            failures: 0,
            locked_until: None,
        }
    }
}

impl BackupAttempts {
    pub fn remaining_secs(&self) -> u64 {
        let Some(until) = self.locked_until else {
            return 0;
        };
        let now = Instant::now();
        if now >= until {
            0
        } else {
            let rem = until.duration_since(now);
            rem.as_secs() + if rem.subsec_nanos() > 0 { 1 } else { 0 }
        }
    }

    pub fn try_unlock(&mut self, env: &Value, password: &str, whole_file: bool) -> Result<Value, String> {
        let rem = self.remaining_secs();
        if rem > 0 {
            return Err(format!("LOCKED:{rem}"));
        }
        match open_envelope(env, password, whole_file) {
            Ok(val) => {
                self.failures = 0;
                self.locked_until = None;
                Ok(val)
            }
            Err(_) => {
                self.failures = self.failures.saturating_add(1);
                if self.failures >= MAX_UNLOCK_FAILURES {
                    self.locked_until = Some(Instant::now() + std::time::Duration::from_secs(LOCKOUT_SECS));
                    self.failures = 0;
                    Err(format!("LOCKED:{LOCKOUT_SECS}"))
                } else {
                    Err("Incorrect password or damaged file. Nothing changed.".to_string())
                }
            }
        }
    }
}

fn global_attempts() -> &'static Mutex<BackupAttempts> {
    static ATTEMPTS: OnceLock<Mutex<BackupAttempts>> = OnceLock::new();
    ATTEMPTS.get_or_init(|| Mutex::new(BackupAttempts::default()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportResult {
    pub filename: String,
    pub json: String,
    pub encrypted: bool,
    pub byte_size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub needs_password: bool,
    pub legacy_secrets: bool,
    pub is_legacy_pc_format: bool,
    pub device_class: String,
    pub app_version: String,
    pub profiles: usize,
    pub addons: usize,
    pub favorites: usize,
    pub progress: usize,
    pub servers: usize,
    pub collections: usize,
    pub plugins: usize,
    pub has_secrets: bool,
    pub skipped: Vec<String>,
    pub locked_seconds_remaining: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreResult {
    pub state: DesktopState,
    pub mode: String,
    pub skipped: Vec<String>,
    pub applied_sections: Vec<String>,
    pub secrets_applied: bool,
    pub failed_part: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct BackupPlan {
    pub sections: Map<String, Value>,
    pub bad: Vec<String>,
    pub envelope: Option<Value>,
    pub unlocked: bool,
    pub device_class: String,
    pub app_version: String,
}

impl BackupPlan {
    pub fn needs_password(&self) -> bool {
        self.envelope.is_some()
    }

    pub fn has_secrets(&self) -> bool {
        self.sections.contains_key("secrets")
    }

    pub fn legacy_secrets(&self) -> bool {
        self.has_secrets() && !self.unlocked
    }

    pub fn count(&self, key: &str) -> usize {
        let field = match key {
            "favorites" | "progress" => "items",
            "plugins" => "repositories",
            other => other,
        };
        self.sections
            .get(key)
            .and_then(|v| v.get(field))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|it| it.get("deleted").and_then(|d| d.as_bool()) != Some(true))
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn to_preview(&self, locked_secs: u64) -> BackupPreview {
        if self.needs_password() {
            return BackupPreview {
                needs_password: true,
                device_class: self.device_class.clone(),
                app_version: self.app_version.clone(),
                locked_seconds_remaining: locked_secs,
                ..BackupPreview::default()
            };
        }
        BackupPreview {
            needs_password: false,
            legacy_secrets: self.legacy_secrets(),
            is_legacy_pc_format: false,
            device_class: self.device_class.clone(),
            app_version: self.app_version.clone(),
            profiles: self.count("profiles"),
            addons: self.count("addons"),
            favorites: self.count("favorites"),
            progress: self.count("progress"),
            servers: self.count("servers"),
            collections: self.count("collections"),
            plugins: self.count("plugins"),
            has_secrets: self.has_secrets(),
            skipped: self.bad.clone(),
            locked_seconds_remaining: locked_secs,
        }
    }
}

/// Cleans server `baseUrl` matching Android `FullBackup.cleanBase`:
/// strips userinfo, fragment, and secret query parameters (`password`, `passwd`, `access_token`, `auth_token`).
pub fn clean_server_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty server URL".to_string());
    }
    let mut parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("Invalid server URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Server URL must be http or https".to_string());
    }
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    parsed.set_fragment(None);
    let kept_pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| {
            !matches!(
                k.to_ascii_lowercase().as_str(),
                "password" | "passwd" | "access_token" | "auth_token"
            )
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if kept_pairs.is_empty() {
        parsed.set_query(None);
    } else {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in kept_pairs {
            qp.append_pair(&k, &v);
        }
    }
    let out = parsed.to_string();
    if parsed.path() == "/" && parsed.query().is_none() {
        Ok(out.trim_end_matches('/').to_string())
    } else {
        Ok(out)
    }
}

fn decode_b64_std(obj: &Value, key: &str) -> Result<Vec<u8>, String> {
    let s = obj
        .get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Missing envelope field {key}"))?;
    B64_STD
        .decode(s.trim())
        .map_err(|_| format!("Invalid Base64 in envelope field {key}"))
}

fn validate_envelope(obj: &Value) -> Result<(), String> {
    let kdf = String::from_utf8(decode_b64_std(obj, "kdf")?)
        .map_err(|_| "Invalid KDF encoding".to_string())?;
    let iterations = String::from_utf8(decode_b64_std(obj, "iterations")?)
        .map_err(|_| "Invalid iterations encoding".to_string())?;
    if kdf != KDF_NAME || iterations != KDF_ROUNDS.to_string() {
        return Err("Unsupported backup encryption parameters".to_string());
    }
    let salt = decode_b64_std(obj, "salt")?;
    let iv = decode_b64_std(obj, "iv")?;
    let ct = decode_b64_std(obj, "ciphertext")?;
    if salt.len() != 16 || iv.len() != 12 || ct.len() < 16 {
        return Err("Invalid backup encryption envelope lengths".to_string());
    }
    Ok(())
}

fn seal_sections(obj: &Value, password: &str) -> Result<Value, String> {
    if password.trim().is_empty() {
        return Err("Backup password cannot be empty".to_string());
    }
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut iv);
    let mut key = pbkdf2_sha256_bytes(password.as_bytes(), &salt, KDF_ROUNDS);
    let mut plain = serde_json::to_vec(obj).map_err(|e| e.to_string())?;
    let ct_res = aes_gcm_encrypt_with_aad(&key, &iv, AAD_SECTIONS, &plain);
    key.fill(0);
    plain.fill(0);
    let ct = ct_res?;
    Ok(json!({
        "kdf": B64_STD.encode(KDF_NAME.as_bytes()),
        "iterations": B64_STD.encode(KDF_ROUNDS.to_string().as_bytes()),
        "salt": B64_STD.encode(salt),
        "iv": B64_STD.encode(iv),
        "ciphertext": B64_STD.encode(ct),
    }))
}

pub fn open_envelope(obj: &Value, password: &str, whole_file: bool) -> Result<Value, String> {
    if password.trim().is_empty() {
        return Err("Backup password cannot be empty".to_string());
    }
    validate_envelope(obj)?;
    let salt = decode_b64_std(obj, "salt")?;
    let iv_vec = decode_b64_std(obj, "iv")?;
    let ct = decode_b64_std(obj, "ciphertext")?;
    let mut iv = [0u8; 12];
    iv.copy_from_slice(&iv_vec);
    let aad = if whole_file { AAD_SECTIONS } else { AAD_SECRETS };
    let mut key = pbkdf2_sha256_bytes(password.as_bytes(), &salt, KDF_ROUNDS);
    let plain_opt = aes_gcm_decrypt_with_aad(&key, &iv, aad, &ct);
    key.fill(0);
    let mut plain = plain_opt.ok_or_else(|| "Decryption failed".to_string())?;
    let parsed_res = serde_json::from_slice::<Value>(&plain)
        .map_err(|_| "Invalid decrypted JSON".to_string());
    plain.fill(0);
    let decoded = parsed_res?;
    if !decoded.is_object() {
        return Err("Decrypted backup payload must be a JSON object".to_string());
    }
    if whole_file {
        Ok(decoded)
    } else {
        clean_secrets_value(&decoded)
    }
}

fn clean_secrets_value(val: &Value) -> Result<Value, String> {
    let mut obj = val
        .as_object()
        .cloned()
        .ok_or_else(|| "Secrets section must be a JSON object".to_string())?;
    if let Some(fv) = obj.get("formatVersion") {
        if fv.as_i64() != Some(1) {
            return Err("Unsupported secrets formatVersion".to_string());
        }
    }
    for field in ["debrid", "profilePins", "tmdb", "trakt"] {
        if let Some(v) = obj.get(field) {
            if !v.is_object() {
                return Err(format!("Secrets field {field} must be an object"));
            }
        }
    }
    if let Some(servers_arr) = obj.get("servers").and_then(|v| v.as_array()) {
        let mut cleaned = Vec::with_capacity(servers_arr.len());
        for el in servers_arr {
            let mut row = el
                .as_object()
                .cloned()
                .ok_or_else(|| "Server secret entry must be an object".to_string())?;
            let raw_url = row
                .get("baseUrl")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Server secret missing baseUrl".to_string())?;
            row.insert("baseUrl".into(), json!(clean_server_base_url(raw_url)?));
            cleaned.push(Value::Object(row));
        }
        obj.insert("servers".into(), Value::Array(cleaned));
    }
    Ok(Value::Object(obj))
}

fn is_server_origin_url(raw: &str, non_webdav_origins: &HashSet<String>) -> bool {
    if raw.starts_with("quernsrv://") {
        return true;
    }
    if let Ok(parsed) = reqwest::Url::parse(raw) {
        if let Some(host) = parsed.host_str() {
            let port = parsed.port_or_known_default().unwrap_or(0);
            let origin = format!("{}://{}:{}", parsed.scheme(), host.to_ascii_lowercase(), port);
            return non_webdav_origins.contains(&origin);
        }
    }
    false
}

fn collect_non_webdav_origins(sections: &Map<String, Value>) -> HashSet<String> {
    let mut set = HashSet::new();
    if let Some(arr) = sections
        .get("servers")
        .and_then(|s| s.get("servers"))
        .and_then(|a| a.as_array())
    {
        for row in arr {
            let ty = row.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ty.eq_ignore_ascii_case("WEBDAV") {
                continue;
            }
            if let Some(raw) = row.get("baseUrl").and_then(|v| v.as_str()) {
                if let Ok(parsed) = reqwest::Url::parse(raw) {
                    if let Some(host) = parsed.host_str() {
                        let port = parsed.port_or_known_default().unwrap_or(0);
                        set.insert(format!(
                            "{}://{}:{}",
                            parsed.scheme(),
                            host.to_ascii_lowercase(),
                            port
                        ));
                    }
                }
            }
        }
    }
    set
}

fn clean_media_urls_in_sections(sections: &mut Map<String, Value>) {
    let origins = collect_non_webdav_origins(sections);
    for key in ["favorites", "progress"] {
        if let Some(sec_obj) = sections.get_mut(key).and_then(|v| v.as_object_mut()) {
            if let Some(items) = sec_obj.get_mut("items").and_then(|v| v.as_array_mut()) {
                for item in items.iter_mut() {
                    if let Some(map) = item.as_object_mut() {
                        if key == "progress" {
                            // Never export lastStreamUrl!
                            map.remove("lastStreamUrl");
                        }
                        for art_key in ["posterUrl", "backdropUrl"] {
                            let should_clear = map
                                .get(art_key)
                                .and_then(|v| v.as_str())
                                .map(|s| is_server_origin_url(s, &origins))
                                .unwrap_or(false);
                            if should_clear {
                                map.insert(art_key.into(), Value::Null);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Builds a `quern-backup` v1 JSON export from current desktop state & local DPAPI stores.
/// - NEVER exports built-in TMDB key, `lastStreamUrl`, account session, sync revisions, or `enc_key`.
/// - Public `servers` section strips passwords/tokens/userinfo/secret query params.
/// - When `include_secrets == true`, a non-blank `password` is required and the ENTIRE section map
///   (including `secrets` and all addon manifest URLs) is encrypted with AES-256-GCM (AAD `quern-backup:1:sections`).
/// - Includes empty `settings_tv` and `settings_phone` objects plus PC's `settings_desktop` so
///   backups round-trip cleanly with Android TV & phone.
pub fn export_quern_backup_v1(
    config_dir: &PathBuf,
    state: &DesktopState,
    app_version: &str,
    include_secrets: bool,
    password: Option<&str>,
) -> Result<BackupExportResult, String> {
    if include_secrets {
        let pw = password.unwrap_or("").trim();
        if pw.is_empty() {
            return Err("Enter a password to protect keys and addon links.".to_string());
        }
    }

    let now = now_ms();
    let meta = load_sync_meta(config_dir);
    let debrid_keys = debrid::load_all_keys(config_dir);
    let all_servers = servers::load_all_servers(config_dir);
    let user_tmdb = tmdb::load_user_tmdb_config(config_dir);

    let mut sections = Map::new();
    for key in [
        "settings",
        "settings_desktop",
        "profiles",
        "addons",
        "collections",
        "plugins",
        "favorites",
        "progress",
    ] {
        if let Some(val) =
            build_section_payload_with_secrets(key, state, &meta, &debrid_keys, &all_servers, now)
        {
            sections.insert(key.to_string(), val);
        }
    }

    // Android compatibility: include both hardware classes as empty objects.
    sections.insert("settings_tv".into(), json!({ "formatVersion": 1, "values": {} }));
    sections.insert("settings_phone".into(), json!({ "formatVersion": 1, "values": {} }));

    // Public servers section: strictly id, name, type, clean baseUrl, enabled (NO tokens/passwords!).
    let mut public_servers = Vec::with_capacity(all_servers.len());
    for s in &all_servers {
        let clean_url = clean_server_base_url(&s.base_url).unwrap_or_else(|_| s.base_url.clone());
        public_servers.push(json!({
            "id": s.id,
            "name": s.name,
            "type": s.server_type.wire_name(),
            "baseUrl": clean_url,
            "enabled": s.enabled,
        }));
    }
    sections.insert(
        "servers".into(),
        json!({ "formatVersion": 1, "servers": public_servers }),
    );

    clean_media_urls_in_sections(&mut sections);

    let mut root = Map::new();
    root.insert("format".into(), json!("quern-backup"));
    root.insert("version".into(), json!(1));
    root.insert("createdAt".into(), json!(now));
    root.insert("appVersion".into(), json!(app_version));
    root.insert("deviceClass".into(), json!("desktop"));

    let encrypted = include_secrets;
    if encrypted {
        // Build secrets strictly from USER/synced keys — NEVER the built-in TMDB key!
        let mut secrets = Map::new();
        secrets.insert("formatVersion".into(), json!(1));

        let mut debrid_map = Map::new();
        for (svc, key) in &debrid_keys {
            if !key.trim().is_empty() {
                debrid_map.insert(svc.wire_name().to_string(), json!(key));
            }
        }
        secrets.insert("debrid".into(), Value::Object(debrid_map));

        let mut secret_servers = Vec::with_capacity(all_servers.len());
        for s in &all_servers {
            let clean_url = clean_server_base_url(&s.base_url).unwrap_or_else(|_| s.base_url.clone());
            secret_servers.push(json!({
                "id": s.id,
                "name": s.name,
                "type": s.server_type.wire_name(),
                "baseUrl": clean_url,
                "username": s.username,
                "userId": s.user_id,
                "password": s.password,
                "token": s.token,
                "enabled": s.enabled,
            }));
        }
        secrets.insert("servers".into(), Value::Array(secret_servers));

        if let Some((api_key, language)) = user_tmdb {
            secrets.insert(
                "tmdb".into(),
                json!({ "apiKey": api_key, "language": language }),
            );
        }

        let mut pins = Map::new();
        for p in &state.profiles {
            if let Some(ref h) = p.pin_code {
                if pin::is_hashed(h) {
                    pins.insert(p.id.clone(), json!(h));
                }
            }
        }
        secrets.insert("profilePins".into(), Value::Object(pins));

        sections.insert("secrets".into(), Value::Object(secrets));
        let sealed = seal_sections(&Value::Object(sections), password.unwrap_or("").trim())?;
        root.insert("encrypted".into(), json!(true));
        root.insert("sections".into(), sealed);
    } else {
        root.insert("sections".into(), Value::Object(sections));
    }

    let json_text = serde_json::to_string(&Value::Object(root)).map_err(|e| e.to_string())?;
    let byte_size = json_text.len();
    if byte_size > BACKUP_LIMIT {
        return Err("Backup exceeds the 20 MiB limit.".to_string());
    }

    Ok(BackupExportResult {
        filename: backup_filename(now),
        json: json_text,
        encrypted,
        byte_size,
    })
}

fn validate_section_map(input: &Map<String, Value>, unlocked: bool) -> Result<BackupPlan, String> {
    let mut valid = Map::new();
    let mut bad = Vec::new();

    for key in PUBLIC_SECTION_KEYS.iter().chain(["secrets"].iter()) {
        // Ignore foreign hardware-class settings on PC!
        if *key == "settings_tv" || *key == "settings_phone" {
            continue;
        }
        let Some(value) = input.get(*key) else {
            continue;
        };
        let res = validate_single_section(key, value, unlocked);
        match res {
            Ok(cleaned) => {
                valid.insert((*key).to_string(), cleaned);
            }
            Err(_) => {
                bad.push((*key).to_string());
            }
        }
    }

    if unlocked && !valid.contains_key("secrets") && input.contains_key("secrets") && !bad.contains(&"secrets".to_string()) {
        bad.push("secrets".to_string());
    }
    if !valid.keys().any(|k| k != "secrets") {
        return Err("Backup contains no valid data sections.".to_string());
    }

    clean_media_urls_in_sections(&mut valid);

    Ok(BackupPlan {
        sections: valid,
        bad,
        envelope: None,
        unlocked,
        device_class: String::new(),
        app_version: String::new(),
    })
}

fn validate_single_section(key: &str, value: &Value, unlocked: bool) -> Result<Value, String> {
    let obj = value
        .as_object()
        .ok_or_else(|| format!("Section {key} must be an object"))?;
    if key != "secrets" {
        if let Some(fv) = obj.get("formatVersion") {
            if fv.as_i64() != Some(1) {
                return Err(format!("Unsupported formatVersion in {key}"));
            }
        }
    }
    if key == "collections" && obj.get("version").and_then(|v| v.as_i64()) != Some(1) {
        return Err("collections version must be 1".to_string());
    }
    match key {
        "secrets" => {
            if unlocked {
                clean_secrets_value(value)
            } else {
                validate_envelope(value)?;
                Ok(value.clone())
            }
        }
        "settings" | "settings_desktop" => {
            let values = obj
                .get("values")
                .and_then(|v| v.as_object())
                .ok_or_else(|| format!("{key} missing values object"))?;
            for bfield in ["sidebarAutoHide", "pluginsEnabled", "matchFrameRate"] {
                if let Some(v) = values.get(bfield) {
                    if !v.is_boolean() {
                        return Err(format!("{bfield} must be boolean"));
                    }
                }
            }
            if let Some(sc) = values.get("screenScalePercent") {
                let n = sc.as_i64().ok_or("screenScalePercent must be integer")?;
                if !(75..=100).contains(&n) {
                    return Err("screenScalePercent out of bounds".to_string());
                }
            }
            Ok(value.clone())
        }
        "profiles" | "collections" | "addons" | "servers" | "favorites" | "progress" | "plugins" => {
            let field = match key {
                "favorites" | "progress" => "items",
                "plugins" => "repositories",
                other => other,
            };
            let rows = obj
                .get(field)
                .and_then(|v| v.as_array())
                .ok_or_else(|| format!("{key} missing {field} array"))?;
            if key == "profiles" && rows.is_empty() {
                return Err("profiles cannot be empty".to_string());
            }
            if key == "addons" {
                for lf in ["hiddenCatalogKeys", "homeRowOrder"] {
                    if let Some(arr) = obj.get(lf).and_then(|v| v.as_array()) {
                        for it in arr {
                            if !it.is_string() {
                                return Err(format!("{lf} must contain strings"));
                            }
                        }
                    }
                }
            }
            let mut ids = HashSet::new();
            for row in rows {
                let item = row.as_object().ok_or("Row must be object")?;
                let req_str = |f: &str| -> Result<String, String> {
                    item.get(f)
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                        .ok_or_else(|| format!("{key} missing {f}"))
                };
                match key {
                    "profiles" | "collections" => {
                        let id = req_str("id")?;
                        if !ids.insert(id) {
                            return Err(format!("Duplicate id in {key}"));
                        }
                        let _ = req_str("name")?;
                    }
                    "addons" => {
                        let url = req_str("manifestUrl")?;
                        let u = reqwest::Url::parse(&url).map_err(|_| "Invalid addon manifestUrl")?;
                        if u.scheme() != "http" && u.scheme() != "https" {
                            return Err("Addon URL must be http or https".to_string());
                        }
                        if let Some(en) = item.get("enabled") {
                            if !en.is_boolean() {
                                return Err("enabled must be boolean".to_string());
                            }
                        }
                        if let Some(ord) = item.get("order") {
                            if ord.as_i64().map(|n| n < 0).unwrap_or(true) {
                                return Err("order must be >= 0".to_string());
                            }
                        }
                    }
                    "servers" => {
                        let id = req_str("id")?;
                        if !ids.insert(id) {
                            return Err("Duplicate server id".to_string());
                        }
                        let _ = req_str("name")?;
                        let ty = req_str("type")?;
                        if MediaServerType::from_wire_name(&ty).is_none() {
                            return Err(format!("Unknown server type: {ty}"));
                        }
                        let _ = clean_server_base_url(&req_str("baseUrl")?)?;
                        if let Some(en) = item.get("enabled") {
                            if !en.is_boolean() {
                                return Err("enabled must be boolean".to_string());
                            }
                        }
                    }
                    "favorites" | "progress" => {
                        let _ = req_str("profileId")?;
                        let _ = req_str("contentId")?;
                        let updated = item
                            .get("updatedAt")
                            .and_then(|v| v.as_i64())
                            .ok_or("Missing updatedAt")?;
                        if updated < 0 {
                            return Err("updatedAt must be >= 0".to_string());
                        }
                        let deleted = match item.get("deleted") {
                            None => false,
                            Some(v) => v.as_bool().ok_or("deleted must be boolean")?,
                        };
                        if !deleted {
                            let _ = req_str("title")?;
                        }
                    }
                    "plugins" => {
                        let _ = req_str("repoId")?;
                    }
                    _ => {}
                }
            }
            Ok(value.clone())
        }
        _ => Err(format!("Unknown section {key}")),
    }
}

pub fn parse_quern_backup_v1(raw: &str) -> Result<BackupPlan, String> {
    if raw.is_empty() || raw.len() > BACKUP_LIMIT {
        return Err("Backup file is empty or exceeds the 20 MiB limit.".to_string());
    }
    let root: Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid backup JSON: {e}"))?;
    let obj = root
        .as_object()
        .ok_or_else(|| "Backup root must be a JSON object.".to_string())?;
    if obj.get("format").and_then(|v| v.as_str()) != Some("quern-backup")
        || obj.get("version").and_then(|v| v.as_i64()) != Some(1)
    {
        return Err("Not a valid quern-backup v1 file.".to_string());
    }
    let device_class = obj
        .get("deviceClass")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let app_version = obj
        .get("appVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let sections_val = obj
        .get("sections")
        .ok_or_else(|| "Backup missing sections.".to_string())?;
    let encrypted = match obj.get("encrypted") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| "encrypted field must be boolean.".to_string())?,
    };
    if encrypted {
        validate_envelope(sections_val)?;
        return Ok(BackupPlan {
            sections: Map::new(),
            bad: Vec::new(),
            envelope: Some(sections_val.clone()),
            unlocked: false,
            device_class,
            app_version,
        });
    }
    let sections_map = sections_val
        .as_object()
        .ok_or_else(|| "sections must be a JSON object.".to_string())?;
    let mut plan = validate_section_map(sections_map, false)?;
    plan.device_class = device_class;
    plan.app_version = app_version;
    Ok(plan)
}

pub fn unlock_quern_backup_v1(raw: &str, password: &str) -> Result<BackupPlan, String> {
    let plan = parse_quern_backup_v1(raw)?;
    let Some(env) = plan.envelope else {
        return Ok(plan);
    };
    let unlocked_val = {
        let mut attempts = global_attempts()
            .lock()
            .map_err(|_| "Internal lock error".to_string())?;
        attempts.try_unlock(&env, password, true)?
    };
    let sections_map = unlocked_val
        .as_object()
        .ok_or_else(|| "Decrypted backup sections must be an object.".to_string())?;
    let mut unlocked_plan = validate_section_map(sections_map, true)?;
    unlocked_plan.device_class = plan.device_class;
    unlocked_plan.app_version = plan.app_version;
    Ok(unlocked_plan)
}

fn is_quern_backup_v1_json(raw: &str) -> bool {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("format").and_then(|f| f.as_str()).map(|s| s == "quern-backup"))
        .unwrap_or(false)
}

pub fn preview_backup(raw: &str) -> Result<BackupPreview, String> {
    let locked_secs = global_attempts()
        .lock()
        .map(|a| a.remaining_secs())
        .unwrap_or(0);
    if is_quern_backup_v1_json(raw) {
        let plan = parse_quern_backup_v1(raw)?;
        return Ok(plan.to_preview(locked_secs));
    }
    // B4: Legacy PC DesktopState backup preview (read-only compatibility)
    let legacy: DesktopState =
        serde_json::from_str(raw).map_err(|e| format!("Invalid backup JSON: {e}"))?;
    Ok(BackupPreview {
        needs_password: false,
        legacy_secrets: false,
        is_legacy_pc_format: true,
        device_class: "desktop".to_string(),
        app_version: "legacy".to_string(),
        profiles: legacy.profiles.len(),
        addons: legacy.addons.len(),
        favorites: legacy.favorites.len(),
        progress: legacy.progress.len(),
        servers: 0,
        collections: legacy.collections.len(),
        plugins: legacy.plugin_repos.len(),
        has_secrets: false,
        skipped: Vec::new(),
        locked_seconds_remaining: 0,
    })
}

fn parse_collections_array(obj: &Value) -> Result<Vec<HomeCollection>, String> {
    let arr = obj
        .get("collections")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "collections array missing".to_string())?;
    let mut out = Vec::with_capacity(arr.len());
    for el in arr {
        let c: HomeCollection =
            serde_json::from_value(el.clone()).map_err(|e| format!("Invalid collection: {e}"))?;
        out.push(c);
    }
    Ok(out)
}

fn parse_plugin_records(obj: &Value) -> Result<Vec<(PluginRepository, bool, u64)>, String> {
    let arr = obj
        .get("repositories")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "repositories array missing".to_string())?;
    let mut out = Vec::with_capacity(arr.len());
    for el in arr {
        let m = el.as_object().ok_or("repository must be object")?;
        let repo_id = m
            .get("repoId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or("repository missing repoId")?
            .to_string();
        let updated_at = m.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let deleted = m.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false);
        if deleted {
            out.push((
                PluginRepository {
                    id: repo_id,
                    manifest_url: String::new(),
                    name: String::new(),
                    description: String::new(),
                    version: String::new(),
                    enabled: false,
                    order: 0,
                    updated_at,
                    accepted_at: None,
                    plugins: Vec::new(),
                    unresolved: true,
                },
                true,
                updated_at,
            ));
            continue;
        }
        let manifest_url = m
            .get("manifestUrl")
            .and_then(|v| v.as_str())
            .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
            .ok_or("repository missing valid manifestUrl")?
            .to_string();
        let enabled = m.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        let order = m.get("order").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let accepted_at = m.get("acceptedAt").and_then(|v| v.as_u64());
        let plugins: Vec<PluginItem> = m
            .get("plugins")
            .and_then(|v| v.as_array())
            .map(|pa| {
                pa.iter()
                    .filter_map(|pe| {
                        let pid = pe.get("pluginId").and_then(|v| v.as_str())?.to_string();
                        Some(PluginItem {
                            id: pid.clone(),
                            name: pid,
                            version: String::new(),
                            script_url: String::new(),
                            sha256: None,
                            types: Vec::new(),
                            hosts: Vec::new(),
                            enabled: pe.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
                            order: pe.get("order").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
                            consecutive_failures: 0,
                            auto_disabled: false,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push((
            PluginRepository {
                id: repo_id.clone(),
                manifest_url,
                name: repo_id,
                description: String::new(),
                version: String::new(),
                enabled,
                order,
                updated_at,
                accepted_at,
                plugins,
                unresolved: true,
            },
            false,
            updated_at,
        ));
    }
    Ok(out)
}

fn apply_settings_values(target: &mut DesktopState, values: &Map<String, Value>) {
    if let Some(lang) = values.get("language").and_then(|v| v.as_str()) {
        match lang.to_ascii_uppercase().as_str() {
            "ARABIC" | "AR" => target.language = "ar".to_string(),
            "ENGLISH" | "EN" => target.language = "en".to_string(),
            _ => {}
        }
    }
    let raw_theme = values.get("theme").and_then(|v| v.as_str());
    let raw_accent = values.get("accentColor").and_then(|v| v.as_str());
    if let Some(mapped) = from_stored_theme(raw_theme, raw_accent) {
        target.theme = mapped.to_string();
    }
    if let Some(v) = values.get("hideEpisodeSpoilers").and_then(|v| v.as_bool()) {
        target.home_prefs.hide_episode_spoilers = v;
    }
    if let Some(v) = values.get("spoilerShieldEnabled").and_then(|v| v.as_bool()) {
        target.home_prefs.hide_episode_spoilers = v;
    }
    if let Some(v) = values.get("seekPreviewImagesEnabled").and_then(|v| v.as_bool()) {
        target.playback_prefs.seek_preview_images_enabled = v;
    }
    if let Some(v) = values.get("autoSkipIntro").and_then(|v| v.as_bool()) {
        target.playback_prefs.skip_intro_enabled = v;
    }
    if let Some(v) = values.get("autoSkipOutro").and_then(|v| v.as_bool()) {
        target.playback_prefs.skip_outro_enabled = v;
    }
    if let Some(v) = values.get("navigationStyle").and_then(|v| v.as_str()) {
        target.navigation_style = v.to_string();
    }
    if let Some(v) = values.get("sidebarAutoHide").and_then(|v| v.as_bool()) {
        target.sidebar_auto_hide = v;
    }
    if let Some(v) = values.get("cardSize").and_then(|v| v.as_str()) {
        target.home_prefs.card_size = v.to_ascii_lowercase();
    }
    if let Some(v) = values.get("screenScalePercent").and_then(|v| v.as_i64()) {
        if (75..=100).contains(&v) {
            target.ui_scale_percent = v as u32;
        }
    }
    // Only apply AMOLED when explicitly stamped with amoledModeVersion == 1 (matches Android contract)
    if values.get("amoledModeVersion").and_then(|v| v.as_i64()) == Some(1) {
        if let Some(v) = values.get("amoledPureBlack").and_then(|v| v.as_bool()) {
            target.amoled_pure_black = v;
        }
    }
}

fn apply_profiles_section(
    target: &mut DesktopState,
    obj: &Value,
    union: bool,
) -> Result<(), String> {
    let arr = obj
        .get("profiles")
        .and_then(|v| v.as_array())
        .ok_or("profiles array missing")?;
    let mut incoming: Vec<UserProfile> = Vec::with_capacity(arr.len());
    for el in arr {
        let m = el.as_object().ok_or("profile must be object")?;
        let id = m
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or("profile missing id")?
            .to_string();
        let name = m
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or("profile missing name")?
            .to_string();
        let existing = target.profiles.iter().find(|p| p.id == id);
        let bg_migrated = migrate_background_key(m.get("backgroundKey").and_then(|v| v.as_str()));
        incoming.push(UserProfile {
            id,
            name,
            avatar_color_hex: m
                .get("avatarColorHex")
                .and_then(|v| v.as_u64())
                .unwrap_or(0xFF4F46E5),
            avatar_key: m
                .get("avatarKey")
                .and_then(|v| v.as_str())
                .map(ToOwned::to_owned),
            avatar_url: m
                .get("avatarUrl")
                .and_then(|v| v.as_str())
                .filter(|u| u.starts_with("https://"))
                .map(ToOwned::to_owned),
            background_key: bg_migrated,
            background_url: m
                .get("backgroundUrl")
                .and_then(|v| v.as_str())
                .filter(|u| u.starts_with("https://"))
                .map(ToOwned::to_owned),
            // PINs travel strictly inside `secrets.profilePins`, never `profiles`.
            pin_code: existing.and_then(|p| p.pin_code.clone()),
        });
    }
    if incoming.is_empty() {
        return Err("profiles cannot be empty".to_string());
    }
    if union {
        let mut by_id: HashMap<String, UserProfile> = target
            .profiles
            .drain(..)
            .map(|p| (p.id.clone(), p))
            .collect();
        for p in incoming {
            by_id.insert(p.id.clone(), p);
        }
        target.profiles = by_id.into_values().collect();
    } else {
        target.profiles = incoming;
    }
    if !target.profiles.iter().any(|p| p.id == target.active_profile_id) {
        target.active_profile_id = target.profiles[0].id.clone();
    }
    Ok(())
}

fn apply_favorites_section(
    target: &mut DesktopState,
    meta: &mut SyncMeta,
    obj: &Value,
    replace: bool,
    now: u64,
) -> Result<(), String> {
    let arr = obj
        .get("items")
        .and_then(|v| v.as_array())
        .ok_or("favorites items missing")?;
    if replace {
        target.favorites.clear();
        meta.favorite_tombstones.clear();
    }
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);
    let mut live_map: HashMap<(String, String), FavoriteItem> = target
        .favorites
        .drain(..)
        .map(|f| ((f.profile_id.clone(), f.content_id.clone()), f))
        .collect();
    let mut tomb_map: HashMap<(String, String), u64> = meta
        .favorite_tombstones
        .drain(..)
        .filter(|t| t.updated_at >= cutoff)
        .map(|t| ((t.profile_id, t.content_id), t.updated_at))
        .collect();

    for el in arr {
        let m = el.as_object().ok_or("favorite row must be object")?;
        let pid = m.get("profileId").and_then(|v| v.as_str()).ok_or("missing profileId")?;
        let cid = m.get("contentId").and_then(|v| v.as_str()).ok_or("missing contentId")?;
        let ts = m.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let deleted = m.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false);
        let key = (pid.to_string(), cid.to_string());
        let cur_live_ts = live_map.get(&key).map(|x| x.updated_at).unwrap_or(0);
        let cur_tomb_ts = tomb_map.get(&key).copied().unwrap_or(0);
        if deleted {
            // Deletion wins ties (>=)
            if ts >= cur_live_ts && ts >= cur_tomb_ts {
                live_map.remove(&key);
                if ts >= cutoff {
                    tomb_map.insert(key, ts);
                }
            }
        } else if ts > cur_live_ts && ts > cur_tomb_ts {
            tomb_map.remove(&key);
            let item = FavoriteItem {
                profile_id: pid.to_string(),
                content_id: cid.to_string(),
                title: m.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                media_type: m
                    .get("mediaType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("movie")
                    .to_string(),
                poster_url: m
                    .get("posterUrl")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                backdrop_url: m
                    .get("backdropUrl")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                year: m.get("year").and_then(|v| v.as_str()).map(ToOwned::to_owned),
                rating: m
                    .get("rating")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                updated_at: ts,
            };
            live_map.insert(key, item);
        }
    }
    target.favorites = live_map.into_values().collect();
    target.favorites.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    meta.favorite_tombstones = tomb_map
        .into_iter()
        .map(|((profile_id, content_id), updated_at)| ItemTombstone {
            profile_id,
            content_id,
            updated_at,
        })
        .collect();
    Ok(())
}

fn apply_progress_section(
    target: &mut DesktopState,
    meta: &mut SyncMeta,
    obj: &Value,
    replace: bool,
    now: u64,
) -> Result<(), String> {
    let arr = obj
        .get("items")
        .and_then(|v| v.as_array())
        .ok_or("progress items missing")?;
    if replace {
        target.progress.clear();
        meta.progress_tombstones.clear();
    }
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);
    let mut live_map: HashMap<(String, String), WatchProgressItem> = target
        .progress
        .drain(..)
        .map(|p| ((p.profile_id.clone(), p.content_id.clone()), p))
        .collect();
    let mut tomb_map: HashMap<(String, String), u64> = meta
        .progress_tombstones
        .drain(..)
        .filter(|t| t.updated_at >= cutoff)
        .map(|t| ((t.profile_id, t.content_id), t.updated_at))
        .collect();

    for el in arr {
        let m = el.as_object().ok_or("progress row must be object")?;
        let pid = m.get("profileId").and_then(|v| v.as_str()).ok_or("missing profileId")?;
        let cid = m.get("contentId").and_then(|v| v.as_str()).ok_or("missing contentId")?;
        let ts = m.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let deleted = m.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false);
        let key = (pid.to_string(), cid.to_string());
        let cur_live_ts = live_map.get(&key).map(|x| x.updated_at).unwrap_or(0);
        let cur_tomb_ts = tomb_map.get(&key).copied().unwrap_or(0);
        if deleted {
            if ts >= cur_live_ts && ts >= cur_tomb_ts {
                live_map.remove(&key);
                if ts >= cutoff {
                    tomb_map.insert(key, ts);
                }
            }
        } else if ts > cur_live_ts && ts > cur_tomb_ts {
            tomb_map.remove(&key);
            let item = WatchProgressItem {
                profile_id: pid.to_string(),
                content_id: cid.to_string(),
                title: m.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                media_type: m
                    .get("mediaType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("movie")
                    .to_string(),
                poster_url: m
                    .get("posterUrl")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                backdrop_url: m
                    .get("backdropUrl")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                position_ms: m.get("positionMs").and_then(|v| v.as_u64()).unwrap_or(0),
                duration_ms: m.get("durationMs").and_then(|v| v.as_u64()).unwrap_or(0),
                episode_id: m
                    .get("episodeId")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                episode_label: m
                    .get("episodeLabel")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                updated_at: ts,
            };
            live_map.insert(key, item);
        }
    }
    target.progress = live_map.into_values().collect();
    target.progress.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    meta.progress_tombstones = tomb_map
        .into_iter()
        .map(|((profile_id, content_id), updated_at)| ItemTombstone {
            profile_id,
            content_id,
            updated_at,
        })
        .collect();
    Ok(())
}

fn apply_secrets_to_stores(
    config_dir: &PathBuf,
    target: &mut DesktopState,
    secrets: &Value,
    replace: bool,
) -> Result<(), String> {
    let obj = secrets
        .as_object()
        .ok_or_else(|| "secrets must be an object".to_string())?;

    if replace {
        debrid::clear_all_keys(config_dir);
        servers::clear_all_servers(config_dir);
        tmdb::clear_user_tmdb_config(config_dir);
    }

    // 1. Debrid keys
    if let Some(dmap) = obj.get("debrid").and_then(|v| v.as_object()) {
        let mut keys = debrid::load_all_keys(config_dir);
        for (wire, val) in dmap {
            if let Some(svc) = DebridServiceType::from_wire_name(wire) {
                let key = val.as_str().unwrap_or("").trim();
                if key.is_empty() {
                    keys.remove(&svc);
                } else {
                    keys.insert(svc, key.to_string());
                }
            }
        }
        let _ = debrid::save_all_keys(config_dir, &keys);
    }

    // 2. Media servers (preserve existing local credentials if a public entry shares the id in Merge)
    if let Some(sarr) = obj.get("servers").and_then(|v| v.as_array()) {
        let mut current = servers::load_all_servers(config_dir);
        for el in sarr {
            let Some(m) = el.as_object() else { continue };
            let Some(id) = m.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
                continue;
            };
            let Some(ty_str) = m.get("type").and_then(|v| v.as_str()) else { continue };
            let Some(server_type) = MediaServerType::from_wire_name(ty_str) else { continue };
            let Some(raw_url) = m.get("baseUrl").and_then(|v| v.as_str()) else { continue };
            let Ok(base_url) = clean_server_base_url(raw_url) else { continue };
            let cfg = MediaServerConfig {
                id: id.to_string(),
                name: m.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                server_type,
                base_url,
                username: m.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                user_id: m.get("userId").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                password: m.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                token: m.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                enabled: m.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
            };
            if let Some(idx) = current.iter().position(|c| c.id == cfg.id) {
                current[idx] = cfg;
            } else {
                current.push(cfg);
            }
        }
        let _ = servers::save_all_servers(config_dir, &current);
    }

    // 3. User TMDB key (never writes built-in key)
    if let Some(tmdb_obj) = obj.get("tmdb").and_then(|v| v.as_object()) {
        let key = tmdb_obj.get("apiKey").and_then(|v| v.as_str()).unwrap_or("").trim();
        let lang = tmdb_obj.get("language").and_then(|v| v.as_str()).unwrap_or("ar-SA").trim();
        if !key.is_empty() {
            let _ = tmdb::save_user_tmdb_config(config_dir, key, lang);
        }
    }

    // 4. Profile PIN hashes (only valid PBKDF2 hashes!)
    if let Some(pmap) = obj.get("profilePins").and_then(|v| v.as_object()) {
        for p in &mut target.profiles {
            if let Some(val) = pmap.get(&p.id) {
                let h = val.as_str().unwrap_or("");
                if pin::is_hashed(h) {
                    p.pin_code = Some(h.to_string());
                } else if h.is_empty() {
                    p.pin_code = None;
                }
            } else if replace {
                p.pin_code = None;
            }
        }
    }
    Ok(())
}

/// Applies a parsed `quern-backup` v1 file in either Merge or Replace mode.
/// - **Replace** requires `confirmation == "Replace"` and runs full `BackupPreflight`
///   (required sections, collections/plugins decode, active network + every addon manifest fetch)
///   BEFORE clearing anything! Account session (`account_session.json`) is ALWAYS retained.
/// - During Replace write, `meta.restore_pending = true` blocks uploads until write completes.
pub async fn restore_quern_backup_v1(
    client: &Client,
    config_dir: &PathBuf,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
    raw: &str,
    password: Option<&str>,
    replace: bool,
    confirmation: &str,
) -> Result<BackupRestoreResult, String> {
    if replace && confirmation != "Replace" {
        return Err("Type Replace exactly to confirm replacing all data on this device.".to_string());
    }

    let mut plan = parse_quern_backup_v1(raw)?;
    let mut legacy_secrets_unlocked: Option<Value> = None;

    if plan.needs_password() {
        let pw = password.unwrap_or("");
        if pw.trim().is_empty() {
            return Err("Backup password required to unlock this file.".to_string());
        }
        plan = unlock_quern_backup_v1(raw, pw)?;
    } else if plan.legacy_secrets() {
        if let Some(pw) = password.filter(|s| !s.trim().is_empty()) {
            let env = plan.sections.get("secrets").cloned().unwrap();
            let unlock_res = {
                let mut attempts = global_attempts()
                    .lock()
                    .map_err(|_| "Internal lock error".to_string())?;
                attempts.try_unlock(&env, pw, false)
            };
            match unlock_res {
                Ok(val) => {
                    legacy_secrets_unlocked = Some(val);
                }
                Err(e) => {
                    if replace {
                        return Err(format!("Replace cancelled (secrets): {e}"));
                    }
                    // In Merge mode, wrong password skips legacy secrets only.
                    plan.bad.push("secrets".to_string());
                }
            }
        } else if replace {
            return Err("Replace cancelled: password required for legacy secrets section.".to_string());
        } else {
            plan.bad.push("secrets".to_string());
        }
    }

    let secrets_to_apply: Option<Value> = if plan.unlocked {
        plan.sections.get("secrets").cloned()
    } else {
        legacy_secrets_unlocked
    };

    // =========================================================================
    // BackupPreflight for Replace mode (ZERO local writes before this passes!)
    // =========================================================================
    let mut prefetched_addons: Option<Vec<InstalledAddon>> = None;
    let mut prepared_collections: Option<Vec<HomeCollection>> = None;
    let mut prepared_plugins: Option<Vec<(PluginRepository, bool, u64)>> = None;

    if replace {
        if let Some(first_bad) = plan.bad.first() {
            return Err(format!("Replace cancelled. Nothing changed. Check section: {first_bad}"));
        }
        for req_key in [
            "profiles",
            "settings",
            "servers",
            "favorites",
            "progress",
            "addons",
            "plugins",
            "collections",
        ] {
            if !plan.sections.contains_key(req_key) {
                return Err(format!("Replace cancelled. Nothing changed. Missing section: {req_key}"));
            }
        }
        if plan.count("profiles") == 0 {
            return Err("Replace cancelled. Nothing changed. Check section: profiles".to_string());
        }
        prepared_collections = Some(
            parse_collections_array(plan.sections.get("collections").unwrap())
                .map_err(|_| "Replace cancelled. Nothing changed. Check section: collections".to_string())?,
        );
        prepared_plugins = Some(
            parse_plugin_records(plan.sections.get("plugins").unwrap())
                .map_err(|_| "Replace cancelled. Nothing changed. Check section: plugins".to_string())?,
        );

        let addons_obj = plan.sections.get("addons").unwrap();
        let addon_rows = addons_obj
            .get("addons")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "Replace cancelled. Nothing changed. Check section: addons".to_string())?;
        let mut seen_urls = HashSet::new();
        let mut targets: Vec<(String, bool)> = Vec::with_capacity(addon_rows.len());
        for row in addon_rows {
            let url = row
                .get("manifestUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Replace cancelled. Nothing changed. Check section: addons".to_string())?
                .to_string();
            let norm = url.to_ascii_lowercase();
            if !seen_urls.insert(norm) {
                return Err("Replace cancelled. Nothing changed. Duplicate addon URL in addons.".to_string());
            }
            let enabled = row.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            targets.push((url, enabled));
        }

        // Preflight: require active network even when there are 0 addons, and fetch EVERY manifest (max 6 concurrent).
        if targets.is_empty() {
            // Lightweight reachability probe using existing client (fails offline).
            let has_net = client
                .head("https://www.msftconnecttest.com/connecttest.txt")
                .timeout(std::time::Duration::from_secs(5))
                .send()
                .await
                .is_ok();
            if !has_net {
                return Err("Replace cancelled. Nothing changed. Active network required.".to_string());
            }
            prefetched_addons = Some(Vec::new());
        } else {
            let fetched_results: Vec<Result<InstalledAddon, String>> = stream::iter(targets)
                .map(|(url, enabled)| async move {
                    let mut addon = fetch_manifest_with_client(client, &url).await?;
                    addon.enabled = enabled;
                    Ok(addon)
                })
                .buffer_unordered(6)
                .collect()
                .await;
            let mut addons_ok = Vec::with_capacity(fetched_results.len());
            for r in fetched_results {
                match r {
                    Ok(a) => addons_ok.push(a),
                    Err(e) => {
                        return Err(format!(
                            "Replace cancelled. Nothing changed. Check section: addons ({e})"
                        ));
                    }
                }
            }
            prefetched_addons = Some(addons_ok);
        }
    }

    // For Merge mode, fetch missing addon manifests best-effort outside lock
    let mut merge_fetched_addons: Vec<InstalledAddon> = Vec::new();
    if !replace {
        if let Some(addons_obj) = plan.sections.get("addons") {
            let existing_urls: HashSet<String> = {
                let _g = state_lock.lock().await;
                read_disk()
                    .addons
                    .into_iter()
                    .map(|a| a.manifest_url.trim().to_ascii_lowercase())
                    .collect()
            };
            if let Some(arr) = addons_obj.get("addons").and_then(|v| v.as_array()) {
                for row in arr {
                    let Some(url) = row.get("manifestUrl").and_then(|v| v.as_str()).map(str::trim) else {
                        continue;
                    };
                    if existing_urls.contains(&url.to_ascii_lowercase()) {
                        continue;
                    }
                    let enabled = row.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                    if let Ok(mut addon) = fetch_manifest_with_client(client, url).await {
                        addon.enabled = enabled;
                        merge_fetched_addons.push(addon);
                    }
                }
            }
        }
    }

    // =========================================================================
    // Commit phase under STATE_LOCK (retains account_session.json!)
    // =========================================================================
    let now = now_ms();
    let mut skipped = plan.bad.clone();
    let mut applied_sections = Vec::new();
    let mut secrets_applied = false;

    let _guard = state_lock.lock().await;
    let mut meta = load_sync_meta(config_dir);
    let mut next_state = read_disk();

    if replace {
        // Block pushes until Replace write finishes!
        meta.restore_pending = true;
        save_sync_meta(config_dir, &meta)?;
        let prev_desktop_lang = next_state.language.clone();
        let prev_desktop_scale = next_state.ui_scale_percent;
        let prev_nav_style = next_state.navigation_style.clone();
        next_state = DesktopState::default();
        // If backup came from Android (no settings_desktop), preserve PC layout defaults cleanly.
        if !plan.sections.contains_key("settings_desktop") {
            next_state.language = prev_desktop_lang;
            next_state.ui_scale_percent = prev_desktop_scale;
            next_state.navigation_style = prev_nav_style;
        }
        // Clear DPAPI keys/servers on Replace (keep account_session.json untouched!)
        debrid::clear_all_keys(config_dir);
        servers::clear_all_servers(config_dir);
        tmdb::clear_user_tmdb_config(config_dir);
    }

    // 1. Settings
    if let Some(s_obj) = plan.sections.get("settings") {
        if let Some(values) = s_obj.get("values").and_then(|v| v.as_object()) {
            apply_settings_values(&mut next_state, values);
            applied_sections.push("settings".to_string());
        }
    }
    if let Some(sd_obj) = plan.sections.get("settings_desktop") {
        if let Some(values) = sd_obj.get("values").and_then(|v| v.as_object()) {
            apply_settings_values(&mut next_state, values);
            applied_sections.push("settings_desktop".to_string());
        }
    }

    // 2. Profiles
    if let Some(p_obj) = plan.sections.get("profiles") {
        match apply_profiles_section(&mut next_state, p_obj, !replace) {
            Ok(()) => applied_sections.push("profiles".to_string()),
            Err(_) => skipped.push("profiles".to_string()),
        }
    }

    // 3. Public servers (in Merge mode, do NOT let a public entry redirect an existing local id's URL)
    if let Some(srv_obj) = plan.sections.get("servers") {
        if let Some(arr) = srv_obj.get("servers").and_then(|v| v.as_array()) {
            let mut current = servers::load_all_servers(config_dir);
            for el in arr {
                let Some(m) = el.as_object() else { continue };
                let Some(id) = m.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
                    continue;
                };
                if current.iter().any(|c| c.id == id) {
                    // Existing server keeps its origin and credentials!
                    continue;
                }
                let Some(ty_str) = m.get("type").and_then(|v| v.as_str()) else { continue };
                let Some(server_type) = MediaServerType::from_wire_name(ty_str) else { continue };
                let Some(raw_url) = m.get("baseUrl").and_then(|v| v.as_str()) else { continue };
                let Ok(base_url) = clean_server_base_url(raw_url) else { continue };
                current.push(MediaServerConfig {
                    id: id.to_string(),
                    name: m.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    server_type,
                    base_url,
                    username: String::new(),
                    user_id: String::new(),
                    password: String::new(),
                    token: String::new(),
                    enabled: m.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
                });
            }
            let _ = servers::save_all_servers(config_dir, &current);
            applied_sections.push("servers".to_string());
        }
    }

    // 4. Secrets (overlay credentials & PIN hashes after profiles & public servers)
    if let Some(ref sec_val) = secrets_to_apply {
        match apply_secrets_to_stores(config_dir, &mut next_state, sec_val, replace) {
            Ok(()) => {
                secrets_applied = true;
                applied_sections.push("secrets".to_string());
            }
            Err(_) => skipped.push("secrets".to_string()),
        }
    }

    // 5. Addons (+ hiddenCatalogKeys & homeRowOrder)
    if let Some(addons_obj) = plan.sections.get("addons") {
        if replace {
            next_state.addons = prefetched_addons.unwrap_or_default();
        } else {
            for addon in merge_fetched_addons {
                if !next_state
                    .addons
                    .iter()
                    .any(|a| a.manifest_url.eq_ignore_ascii_case(&addon.manifest_url))
                {
                    next_state.addons.push(addon);
                }
            }
        }
        if let Some(hk) = addons_obj.get("hiddenCatalogKeys").and_then(|v| v.as_array()) {
            let keys: Vec<String> = hk
                .iter()
                .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                .collect();
            if replace {
                next_state.hidden_catalog_keys = keys;
            } else {
                for k in keys {
                    if !next_state.hidden_catalog_keys.contains(&k) {
                        next_state.hidden_catalog_keys.push(k);
                    }
                }
            }
        }
        if let Some(hro) = addons_obj.get("homeRowOrder").and_then(|v| v.as_array()) {
            let order: Vec<String> = hro
                .iter()
                .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                .collect();
            if replace || next_state.home_row_order.is_empty() {
                next_state.home_row_order = order;
            }
        }
        applied_sections.push("addons".to_string());
    }

    // 6. Collections
    if let Some(c_obj) = plan.sections.get("collections") {
        let cols_res = if let Some(c) = prepared_collections {
            Ok(c)
        } else {
            parse_collections_array(c_obj)
        };
        match cols_res {
            Ok(incoming) => {
                if replace {
                    next_state.collections = incoming;
                } else {
                    for c in incoming {
                        if let Some(idx) = next_state.collections.iter().position(|x| x.id == c.id) {
                            next_state.collections[idx] = c;
                        } else {
                            next_state.collections.push(c);
                        }
                    }
                }
                applied_sections.push("collections".to_string());
            }
            Err(_) => skipped.push("collections".to_string()),
        }
    }

    // 7. Plugins
    if let Some(p_obj) = plan.sections.get("plugins") {
        let recs_res = if let Some(r) = prepared_plugins {
            Ok(r)
        } else {
            parse_plugin_records(p_obj)
        };
        match recs_res {
            Ok(recs) => {
                if replace {
                    next_state.plugin_repos.clear();
                    meta.plugin_tombstones.clear();
                }
                for (repo, deleted, ts) in recs {
                    if deleted {
                        next_state.plugin_repos.retain(|r| r.id != repo.id);
                        meta.plugin_tombstones.push(PluginTombstone {
                            repo_id: repo.id,
                            updated_at: ts,
                        });
                    } else if let Some(idx) = next_state.plugin_repos.iter().position(|r| r.id == repo.id) {
                        if ts >= next_state.plugin_repos[idx].updated_at {
                            next_state.plugin_repos[idx] = repo;
                        }
                    } else {
                        next_state.plugin_repos.push(repo);
                    }
                }
                applied_sections.push("plugins".to_string());
            }
            Err(_) => skipped.push("plugins".to_string()),
        }
    }

    // 8. Favorites & Progress
    if let Some(f_obj) = plan.sections.get("favorites") {
        match apply_favorites_section(&mut next_state, &mut meta, f_obj, replace, now) {
            Ok(()) => applied_sections.push("favorites".to_string()),
            Err(_) => skipped.push("favorites".to_string()),
        }
    }
    if let Some(pr_obj) = plan.sections.get("progress") {
        match apply_progress_section(&mut next_state, &mut meta, pr_obj, replace, now) {
            Ok(()) => applied_sections.push("progress".to_string()),
            Err(_) => skipped.push("progress".to_string()),
        }
    }

    // Persist state & clear restore_pending flag
    write_disk(&next_state)?;
    meta.restore_pending = false;
    // Retain account session intact!
    let _signed_in = load_session(config_dir).is_some();
    save_sync_meta(config_dir, &meta)?;

    Ok(BackupRestoreResult {
        state: next_state,
        mode: if replace { "replace".to_string() } else { "merge".to_string() },
        skipped,
        applied_sections,
        secrets_applied,
        failed_part: None,
        message: if replace {
            "Restore finished (Replace).".to_string()
        } else {
            "Restore finished (Merge).".to_string()
        },
    })
}

#[cfg(test)]
mod backup_tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("quern_backup_test_{label}_{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn backup_filename_formats_utc_date() {
        assert_eq!(backup_filename(0), "quern-backup-1970-01-01.json");
        assert_eq!(backup_filename(1_795_428_930_000), "quern-backup-2026-11-23.json");
    }

    #[test]
    fn clean_server_base_url_strips_credentials_and_secret_query_params() {
        let cleaned = clean_server_base_url(
            "http://user:pass@192.168.1.10:8096/?access_token=SECRET&foo=bar#frag",
        )
        .unwrap();
        assert_eq!(cleaned, "http://192.168.1.10:8096/?foo=bar");
        let root = clean_server_base_url("http://192.168.1.10:8096/").unwrap();
        assert_eq!(root, "http://192.168.1.10:8096");
    }

    #[test]
    fn tv_format_backup_fixture_parses_and_ignores_settings_tv() {
        let tv_json = r#"{
            "format": "quern-backup",
            "version": 1,
            "createdAt": 1763880000000,
            "appVersion": "1.16.1",
            "deviceClass": "tv",
            "sections": {
                "settings": { "formatVersion": 1, "values": { "theme": "EMERALD", "language": "ARABIC" } },
                "settings_tv": { "formatVersion": 1, "values": { "screenScalePercent": 90 } },
                "settings_phone": { "formatVersion": 1, "values": {} },
                "profiles": { "formatVersion": 1, "profiles": [{ "id": "main", "name": "Demo", "avatarColorHex": 4282339954 }] },
                "addons": { "formatVersion": 1, "addons": [{ "manifestUrl": "https://example.com/manifest.json", "name": "Demo Addon", "enabled": true, "order": 0 }] },
                "collections": { "version": 1, "collections": [] },
                "plugins": { "formatVersion": 1, "repositories": [] },
                "servers": { "formatVersion": 1, "servers": [{ "id": "srv1", "name": "Home", "type": "JELLYFIN", "baseUrl": "http://192.168.1.10:8096", "enabled": true }] },
                "favorites": { "formatVersion": 1, "items": [{ "profileId": "main", "contentId": "tt0000001", "title": "Demo Movie", "mediaType": "movie", "posterUrl": "http://192.168.1.10:8096/Items/1/Images/Primary?api_key=leak", "updatedAt": 1000, "deleted": false }] },
                "progress": { "formatVersion": 1, "items": [{ "profileId": "main", "contentId": "tt0000002", "title": "Demo Show", "mediaType": "series", "positionMs": 12000, "durationMs": 60000, "lastStreamUrl": "https://secret.example/stream", "updatedAt": 2000, "deleted": false }] }
            }
        }"#;
        let plan = parse_quern_backup_v1(tv_json).expect("TV backup must parse");
        assert!(!plan.needs_password());
        assert_eq!(plan.device_class, "tv");
        assert!(!plan.sections.contains_key("settings_tv"), "foreign settings_tv must be ignored on PC");
        assert!(!plan.sections.contains_key("settings_phone"));
        assert_eq!(plan.count("profiles"), 1);
        assert_eq!(plan.count("addons"), 1);
        assert_eq!(plan.count("favorites"), 1);
        assert_eq!(plan.count("progress"), 1);
        assert_eq!(plan.count("servers"), 1);
        // Server artwork URL and lastStreamUrl must be scrubbed
        let fav_poster = &plan.sections["favorites"]["items"][0]["posterUrl"];
        assert!(fav_poster.is_null(), "server-origin poster URL must be scrubbed");
        assert!(
            plan.sections["progress"]["items"][0].get("lastStreamUrl").is_none(),
            "lastStreamUrl must be stripped"
        );
    }

    #[test]
    fn sealed_and_unsealed_round_trip_never_leaks_secrets_in_clear() {
        let dir = make_temp_dir("round_trip");
        let mut state = DesktopState::default();
        state.theme = "AMETHYST".to_string();
        state.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt0000001".to_string(),
            title: "Demo".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: Some("2025".to_string()),
            rating: None,
            updated_at: 1000,
        });
        let srv_cfg = MediaServerConfig {
            id: "srv1".to_string(),
            name: "DemoSrv".to_string(),
            server_type: MediaServerType::Jellyfin,
            base_url: "http://192.168.1.10:8096".to_string(),
            username: "demo".to_string(),
            user_id: "u1".to_string(),
            password: "SUPER_SECRET_PASSWORD".to_string(),
            token: "SUPER_SECRET_TOKEN".to_string(),
            enabled: true,
        };
        servers::save_all_servers(&dir, &[srv_cfg]).unwrap();
        let mut dkeys = HashMap::new();
        dkeys.insert(DebridServiceType::TorBox, "DUMMY_DEBRID_SECRET".to_string());
        debrid::save_all_keys(&dir, &dkeys).unwrap();

        // Unsealed export: MUST NOT contain tokens, passwords, or debrid keys in clear!
        let plain = export_quern_backup_v1(&dir, &state, "1.12.0", false, None).unwrap();
        assert!(!plain.encrypted);
        assert!(!plain.json.contains("SUPER_SECRET_TOKEN"));
        assert!(!plain.json.contains("SUPER_SECRET_PASSWORD"));
        assert!(!plain.json.contains("DUMMY_DEBRID_SECRET"));
        let parsed_plain = parse_quern_backup_v1(&plain.json).unwrap();
        assert_eq!(parsed_plain.count("favorites"), 1);
        assert_eq!(parsed_plain.count("servers"), 1);
        assert!(parsed_plain.sections.contains_key("settings_desktop"));

        // Sealed export: encrypted envelope with PBKDF2-HMAC-SHA256 210k + AES-256-GCM
        let sealed = export_quern_backup_v1(&dir, &state, "1.12.0", true, Some("test-pass-123")).unwrap();
        assert!(sealed.encrypted);
        assert!(!sealed.json.contains("SUPER_SECRET_TOKEN"));
        assert!(!sealed.json.contains("DUMMY_DEBRID_SECRET"));
        assert!(!sealed.json.contains("tt0000001"), "entire section map must be sealed");

        let locked_preview = preview_backup(&sealed.json).unwrap();
        assert!(locked_preview.needs_password);
        assert_eq!(locked_preview.favorites, 0, "no counts shown while locked");

        assert!(unlock_quern_backup_v1(&sealed.json, "wrong-pass").is_err());
        let unlocked = unlock_quern_backup_v1(&sealed.json, "test-pass-123").unwrap();
        assert!(unlocked.unlocked);
        assert!(unlocked.has_secrets());
        assert_eq!(unlocked.count("favorites"), 1);
        assert_eq!(
            unlocked.sections["secrets"]["debrid"]["TORBOX"].as_str(),
            Some("DUMMY_DEBRID_SECRET")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn replace_preflight_failure_clears_nothing() {
        let dir = make_temp_dir("replace_abort");
        let lock = AsyncMutex::new(());
        let mut initial = DesktopState::default();
        initial.favorites.push(FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt0000999".to_string(),
            title: "Keep Me".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: 5000,
        });
        let disk_state = Mutex::new(initial.clone());

        // Missing required `collections` section -> Replace aborts BEFORE clearing anything!
        let bad_backup = r#"{
            "format": "quern-backup",
            "version": 1,
            "createdAt": 1763880000000,
            "appVersion": "1.16.1",
            "deviceClass": "tv",
            "sections": {
                "settings": { "formatVersion": 1, "values": {} },
                "profiles": { "formatVersion": 1, "profiles": [{ "id": "main", "name": "Demo", "avatarColorHex": 4282339954 }] },
                "addons": { "formatVersion": 1, "addons": [] },
                "plugins": { "formatVersion": 1, "repositories": [] },
                "servers": { "formatVersion": 1, "servers": [] },
                "favorites": { "formatVersion": 1, "items": [] },
                "progress": { "formatVersion": 1, "items": [] }
            }
        }"#;

        let err = restore_quern_backup_v1(
            &Client::new(),
            &dir,
            &lock,
            || disk_state.lock().unwrap().clone(),
            |s| {
                *disk_state.lock().unwrap() = s.clone();
                Ok(())
            },
            bad_backup,
            None,
            true,
            "Replace",
        )
        .await
        .expect_err("preflight must abort");
        assert!(err.contains("collections"));
        assert_eq!(
            disk_state.lock().unwrap().favorites.len(),
            1,
            "local favorites must remain untouched after aborted Replace"
        );
        assert_eq!(disk_state.lock().unwrap().favorites[0].content_id, "tt0000999");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
