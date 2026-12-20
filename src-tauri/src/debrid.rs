use crate::account::{dpapi_protect_string, dpapi_unprotect_string};
use crate::tmdb::scrub_secret;
use futures::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TORBOX_BASE: &str = "https://api.torbox.app/v1/api";
const REAL_DEBRID_BASE: &str = "https://api.real-debrid.com/rest/1.0";
const ALL_DEBRID_BASE: &str = "https://api.alldebrid.com/v4";
const ALL_DEBRID_AGENT: &str = "QuernWindows";
const PREMIUMIZE_BASE: &str = "https://www.premiumize.me/api";
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DebridServiceType {
    #[serde(rename = "TORBOX")]
    TorBox,
    #[serde(rename = "REAL_DEBRID")]
    RealDebrid,
    #[serde(rename = "ALL_DEBRID")]
    AllDebrid,
    #[serde(rename = "PREMIUMIZE")]
    Premiumize,
}

impl DebridServiceType {
    pub const ALL: [DebridServiceType; 4] = [
        DebridServiceType::TorBox,
        DebridServiceType::RealDebrid,
        DebridServiceType::AllDebrid,
        DebridServiceType::Premiumize,
    ];

    pub fn wire_name(&self) -> &'static str {
        match self {
            Self::TorBox => "TORBOX",
            Self::RealDebrid => "REAL_DEBRID",
            Self::AllDebrid => "ALL_DEBRID",
            Self::Premiumize => "PREMIUMIZE",
        }
    }

    pub fn from_wire_name(s: &str) -> Option<Self> {
        match s.trim() {
            "TORBOX" => Some(Self::TorBox),
            "REAL_DEBRID" => Some(Self::RealDebrid),
            "ALL_DEBRID" => Some(Self::AllDebrid),
            "PREMIUMIZE" => Some(Self::Premiumize),
            _ => None,
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::TorBox => "TorBox",
            Self::RealDebrid => "Real-Debrid",
            Self::AllDebrid => "AllDebrid",
            Self::Premiumize => "Premiumize",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebridAccountStatus {
    pub service: DebridServiceType,
    pub display_name: String,
    pub connected: bool,
    pub username: Option<String>,
    pub plan: Option<String>,
    pub expires_at: Option<String>,
    pub days_remaining: Option<i32>,
    pub expiring_soon: bool,
    #[serde(default)]
    pub sync_ready: bool,
    pub error: Option<String>,
}

impl DebridAccountStatus {
    pub fn disconnected(service: DebridServiceType, error: Option<String>) -> Self {
        Self {
            service,
            display_name: service.display_name().to_string(),
            connected: false,
            username: None,
            plan: None,
            expires_at: None,
            days_remaining: None,
            expiring_soon: false,
            sync_ready: false,
            error,
        }
    }

    pub fn connected(
        service: DebridServiceType,
        username: Option<String>,
        plan: Option<String>,
        expires_at: Option<String>,
    ) -> Self {
        let now = now_ms() as i64;
        let days = days_remaining(expires_at.as_deref(), now);
        Self {
            service,
            display_name: service.display_name().to_string(),
            connected: true,
            username,
            plan,
            expires_at,
            days_remaining: days,
            expiring_soon: is_expiring_soon(days),
            sync_ready: false,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebridCloudItem {
    pub service: DebridServiceType,
    pub id: String,
    pub name: String,
    pub size: Option<u64>,
    pub status: String,
    pub progress_percent: Option<u8>,
    pub ready: bool,
}

#[derive(Debug, Clone)]
struct CloudResolveMeta {
    file_id: Option<String>,
    download_url: Option<String>,
}

static CLOUD_META_CACHE: OnceLock<Mutex<HashMap<(DebridServiceType, String), CloudResolveMeta>>> =
    OnceLock::new();

fn cloud_meta_cache() -> &'static Mutex<HashMap<(DebridServiceType, String), CloudResolveMeta>> {
    CLOUD_META_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn debrid_client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("QuernWindows/1.12.0")
        .build()
        .expect("Debrid HTTP client")
}

// =========================================================================
// DPAPI Key Storage (`debrid_keys.dpapi`)
// =========================================================================

fn keys_file_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("debrid_keys.dpapi")
}

pub fn load_all_keys(config_dir: &PathBuf) -> HashMap<DebridServiceType, String> {
    let Ok(raw) = fs::read_to_string(keys_file_path(config_dir)) else {
        return HashMap::new();
    };
    let Some(plain) = dpapi_unprotect_string(&raw) else {
        return HashMap::new();
    };
    let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&plain) else {
        return HashMap::new();
    };
    map.into_iter()
        .filter_map(|(k, v)| {
            let svc = DebridServiceType::from_wire_name(&k)?;
            let trimmed = v.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some((svc, trimmed))
            }
        })
        .collect()
}

pub fn save_all_keys(
    config_dir: &PathBuf,
    keys: &HashMap<DebridServiceType, String>,
) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Failed creating config dir: {e}"))?;
    let wire_map: HashMap<&str, &str> = keys
        .iter()
        .filter_map(|(svc, v)| {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some((svc.wire_name(), trimmed))
            }
        })
        .collect();
    let path = keys_file_path(config_dir);
    if wire_map.is_empty() {
        let _ = fs::remove_file(&path);
        return Ok(());
    }
    let json = serde_json::to_string(&wire_map).map_err(|e| e.to_string())?;
    let protected = dpapi_protect_string(&json)?;
    let tmp = config_dir.join("debrid_keys.dpapi.tmp");
    fs::write(&tmp, protected).map_err(|e| format!("Failed writing Debrid keys: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed committing Debrid keys: {e}"))?;
    Ok(())
}

pub fn clear_all_keys(config_dir: &PathBuf) {
    let _ = fs::remove_file(keys_file_path(config_dir));
}

/// P1: Local-only list of services with a stored key (no network I/O).
pub fn connected_services(config_dir: &PathBuf) -> Vec<DebridServiceType> {
    let keys = load_all_keys(config_dir);
    DebridServiceType::ALL
        .into_iter()
        .filter(|s| keys.contains_key(s))
        .collect()
}

pub fn scrub_debrid_error(text: &str, keys: &[&str]) -> String {
    let mut out = text.to_string();
    for k in keys {
        out = scrub_secret(&out, k);
    }
    out
}

fn scrub_with_stored(config_dir: &PathBuf, extra_key: &str, text: &str) -> String {
    let stored = load_all_keys(config_dir);
    let mut all: Vec<&str> = stored.values().map(|s| s.as_str()).collect();
    if !extra_key.trim().is_empty() {
        all.push(extra_key.trim());
    }
    scrub_debrid_error(text, &all)
}

// =========================================================================
// DebridStatusHelper port (exact Android semantics)
// =========================================================================

const READY_STATUSES: &[&str] = &[
    "ready",
    "downloaded",
    "cached",
    "completed",
    "complete",
    "finished",
    "seeding",
];

const QUEUED_STATUS_KEYWORDS: &[&str] = &[
    "download", "queue", "wait", "magnet", "meta", "compress", "upload", "check", "pause",
    "pending", "stalled", "caching",
];

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01 (UTC).
fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m = month as i64;
    let d = day as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    Some(era * 146_097 + doe - 719_468)
}

pub fn parse_expiry_millis(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 1. Numeric Unix epoch (seconds or milliseconds)
    if let Ok(num) = trimmed.parse::<i64>() {
        if num <= 0 {
            return None;
        }
        return Some(if num < 10_000_000_000 {
            num.saturating_mul(1000)
        } else {
            num
        });
    }

    // 2. ISO-8601 or "yyyy-MM-dd HH:mm:ss" / "yyyy-MM-dd"
    if trimmed.len() < 10 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = trimmed[0..4].parse().ok()?;
    let month: u32 = trimmed[5..7].parse().ok()?;
    let day: u32 = trimmed[8..10].parse().ok()?;
    let days = days_from_civil(year, month, day)?;

    if trimmed.len() == 10 {
        return Some(days * DAY_MS);
    }

    let sep = bytes[10];
    if sep != b'T' && sep != b't' && sep != b' ' {
        return None;
    }
    if trimmed.len() < 19 || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let hour: i64 = trimmed[11..13].parse().ok()?;
    let min: i64 = trimmed[14..16].parse().ok()?;
    let sec: i64 = trimmed[17..19].parse().ok()?;
    if !(0..=23).contains(&hour) || !(0..=59).contains(&min) || !(0..=59).contains(&sec) {
        return None;
    }

    let mut rest = &trimmed[19..];
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digit_len = after_dot
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .count();
        if digit_len == 0 {
            return None;
        }
        let frac = &after_dot[..digit_len.min(3)];
        let parsed: i64 = frac.parse().ok()?;
        millis = match frac.len() {
            1 => parsed * 100,
            2 => parsed * 10,
            _ => parsed,
        };
        rest = &after_dot[digit_len..];
    }

    let mut tz_offset_ms: i64 = 0;
    if !rest.is_empty() && rest != "Z" && rest != "z" {
        let sign: i64 = if rest.starts_with('+') {
            1
        } else if rest.starts_with('-') {
            -1
        } else {
            return None;
        };
        let tz = &rest[1..];
        let (tz_h, tz_m) = if tz.len() == 5 && tz.as_bytes()[2] == b':' {
            (tz[0..2].parse::<i64>().ok()?, tz[3..5].parse::<i64>().ok()?)
        } else if tz.len() == 4 {
            (tz[0..2].parse::<i64>().ok()?, tz[2..4].parse::<i64>().ok()?)
        } else {
            return None;
        };
        if !(0..=23).contains(&tz_h) || !(0..=59).contains(&tz_m) {
            return None;
        }
        tz_offset_ms = sign * ((tz_h * 60 + tz_m) * 60_000);
    }

    let utc_ms = days * DAY_MS + (hour * 3600 + min * 60 + sec) * 1000 + millis - tz_offset_ms;
    Some(utc_ms)
}

pub fn days_remaining(expires_at: Option<&str>, now_ms_val: i64) -> Option<i32> {
    let raw = expires_at?.trim();
    if raw.is_empty() {
        return None;
    }
    let expiry_ms = parse_expiry_millis(raw)?;
    let diff = (expiry_ms - now_ms_val) as f64;
    Some((diff / (DAY_MS as f64)).floor() as i32)
}

pub fn is_expiring_soon(days: Option<i32>) -> bool {
    matches!(days, Some(d) if d <= 7)
}

pub fn is_uncached_or_queued(status: &str, progress_percent: Option<u8>) -> bool {
    if let Some(pct) = progress_percent {
        if pct <= 99 {
            return true;
        }
    }
    let norm = status.trim().to_lowercase();
    if READY_STATUSES.contains(&norm.as_str()) {
        return false;
    }
    if norm.contains("error") || norm.contains("fail") || norm.contains("dead") {
        return true;
    }
    QUEUED_STATUS_KEYWORDS.iter().any(|kw| norm.contains(kw))
}

#[cfg(test)]
pub fn partition_cloud_items(
    items: Vec<DebridCloudItem>,
) -> (Vec<DebridCloudItem>, Vec<DebridCloudItem>) {
    let mut queued = Vec::new();
    let mut ready = Vec::new();
    for item in items {
        if is_uncached_or_queued(&item.status, item.progress_percent) {
            queued.push(item);
        } else {
            ready.push(item);
        }
    }
    (queued, ready)
}

fn is_video_name(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    [".mkv", ".mp4", ".avi", ".mov", ".m4v", ".webm", ".ts", ".m2ts"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

// =========================================================================
// Pure JSON Parsers (unit-tested with fixtures, no network)
// =========================================================================

pub fn parse_torbox_user_json(root: &Value) -> DebridAccountStatus {
    let svc = DebridServiceType::TorBox;
    if root["success"].as_bool() != Some(true) {
        let detail = root["detail"]
            .as_str()
            .unwrap_or("Authentication failed")
            .to_string();
        return DebridAccountStatus::disconnected(svc, Some(detail));
    }
    let data = &root["data"];
    let email = data["email"]
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| Some("TorBox User".to_string()));
    let plan = match data["plan"].as_i64().unwrap_or(0) {
        1 => "Essential",
        2 => "Pro",
        3 => "Standard",
        _ => "Free / Active",
    }
    .to_string();
    let expires = data["premium_expires_at"].as_str().map(|s| s.to_string());
    DebridAccountStatus::connected(svc, email, Some(plan), expires)
}

pub fn parse_torbox_cached_json(root: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    match &root["data"] {
        Value::Array(arr) => {
            for elem in arr {
                if let Some(h) = elem["hash"].as_str() {
                    out.insert(h.to_lowercase());
                }
            }
        }
        Value::Object(map) => {
            for k in map.keys() {
                out.insert(k.to_lowercase());
            }
        }
        _ => {}
    }
    out
}

pub fn parse_realdebrid_user_json(root: &Value) -> DebridAccountStatus {
    let svc = DebridServiceType::RealDebrid;
    let username = root["username"].as_str().map(|s| s.to_string());
    let plan = root["type"].as_str().map(|s| {
        let mut chars = s.chars();
        match chars.next() {
            Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
            None => String::new(),
        }
    });
    let expires = root["expiration"].as_str().map(|s| s.to_string());
    DebridAccountStatus::connected(svc, username, plan, expires)
}

pub fn parse_alldebrid_user_json(root: &Value) -> DebridAccountStatus {
    let svc = DebridServiceType::AllDebrid;
    if root["status"].as_str() != Some("success") {
        let msg = root["error"]["message"]
            .as_str()
            .unwrap_or("Invalid AllDebrid key")
            .to_string();
        return DebridAccountStatus::disconnected(svc, Some(msg));
    }
    let user = &root["data"]["user"];
    let is_premium = user["isPremium"].as_bool().unwrap_or(false);
    let username = user["username"].as_str().map(|s| s.to_string());
    let expires = user["premiumUntil"]
        .as_i64()
        .filter(|v| *v > 0)
        .map(|v| v.to_string());
    DebridAccountStatus::connected(
        svc,
        username,
        Some(if is_premium { "Premium" } else { "Free" }.to_string()),
        expires,
    )
}

pub fn parse_premiumize_user_json(root: &Value) -> DebridAccountStatus {
    let svc = DebridServiceType::Premiumize;
    if root["status"].as_str() != Some("success") {
        let msg = root["message"]
            .as_str()
            .unwrap_or("Invalid Premiumize key")
            .to_string();
        return DebridAccountStatus::disconnected(svc, Some(msg));
    }
    let username = root["customer_id"]
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| root["customer_id"].as_i64().map(|n| n.to_string()))
        .or_else(|| Some("Premiumize User".to_string()));
    let expires = root["premium_until"]
        .as_i64()
        .filter(|v| *v > 0)
        .map(|v| v.to_string());
    DebridAccountStatus::connected(svc, username, Some("Premium".to_string()), expires)
}

pub fn parse_premiumize_cached_json(root: &Value, target_hashes: &[String]) -> HashSet<String> {
    let mut out = HashSet::new();
    let Some(flags) = root["response"].as_array() else {
        return out;
    };
    for (idx, h) in target_hashes.iter().enumerate() {
        if flags.get(idx).and_then(|v| v.as_bool()) == Some(true) {
            out.insert(h.to_lowercase());
        }
    }
    out
}

// =========================================================================
// Provider HTTP Operations (1:1 port of Android clients)
// =========================================================================

fn build_multipart_form(fields: &[(&str, &str)]) -> (String, String) {
    let boundary = "----QuernWindowsBoundary7e9a3c1f";
    let mut body = String::new();
    for (name, value) in fields {
        body.push_str(&format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
        ));
    }
    body.push_str(&format!("--{boundary}--\r\n"));
    (format!("multipart/form-data; boundary={boundary}"), body)
}

pub async fn validate_key(
    config_dir: &PathBuf,
    service: DebridServiceType,
    api_key: &str,
) -> DebridAccountStatus {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return DebridAccountStatus::disconnected(service, None);
    }
    let client = debrid_client();
    let res: Result<DebridAccountStatus, String> = match service {
        DebridServiceType::TorBox => async {
            let resp = client
                .get(format!("{TORBOX_BASE}/user/me?settings=false"))
                .header("Authorization", format!("Bearer {trimmed}"))
                .send()
                .await
                .map_err(|e| format!("Connection failed: {e}"))?;
            if !resp.status().is_success() {
                return Ok(DebridAccountStatus::disconnected(
                    service,
                    Some(format!("HTTP {}: Invalid TorBox API key", resp.status().as_u16())),
                ));
            }
            let root: Value = resp.json().await.map_err(|e| format!("Invalid response: {e}"))?;
            Ok(parse_torbox_user_json(&root))
        }
        .await,
        DebridServiceType::RealDebrid => async {
            let resp = client
                .get(format!("{REAL_DEBRID_BASE}/user"))
                .header("Authorization", format!("Bearer {trimmed}"))
                .send()
                .await
                .map_err(|e| format!("Connection failed: {e}"))?;
            if !resp.status().is_success() {
                return Ok(DebridAccountStatus::disconnected(
                    service,
                    Some(format!("HTTP {}: Invalid Real-Debrid key", resp.status().as_u16())),
                ));
            }
            let root: Value = resp.json().await.map_err(|e| format!("Invalid response: {e}"))?;
            Ok(parse_realdebrid_user_json(&root))
        }
        .await,
        DebridServiceType::AllDebrid => async {
            let resp = client
                .get(format!(
                    "{ALL_DEBRID_BASE}/user?agent={ALL_DEBRID_AGENT}&apikey={}",
                    urlencoding::encode(trimmed)
                ))
                .send()
                .await
                .map_err(|e| format!("Connection failed: {e}"))?;
            if !resp.status().is_success() {
                return Ok(DebridAccountStatus::disconnected(
                    service,
                    Some(format!("HTTP {}", resp.status().as_u16())),
                ));
            }
            let root: Value = resp.json().await.map_err(|e| format!("Invalid response: {e}"))?;
            Ok(parse_alldebrid_user_json(&root))
        }
        .await,
        DebridServiceType::Premiumize => async {
            let resp = client
                .get(format!(
                    "{PREMIUMIZE_BASE}/account/info?apikey={}",
                    urlencoding::encode(trimmed)
                ))
                .send()
                .await
                .map_err(|e| format!("Connection failed: {e}"))?;
            if !resp.status().is_success() {
                return Ok(DebridAccountStatus::disconnected(
                    service,
                    Some(format!("HTTP {}", resp.status().as_u16())),
                ));
            }
            let root: Value = resp.json().await.map_err(|e| format!("Invalid response: {e}"))?;
            Ok(parse_premiumize_user_json(&root))
        }
        .await,
    };

    match res {
        Ok(mut status) => {
            if let Some(err) = status.error {
                status.error = Some(scrub_with_stored(config_dir, trimmed, &err));
            }
            status
        }
        Err(e) => DebridAccountStatus::disconnected(
            service,
            Some(scrub_with_stored(config_dir, trimmed, &e)),
        ),
    }
}

pub async fn status_all(config_dir: &PathBuf) -> Vec<DebridAccountStatus> {
    let keys = load_all_keys(config_dir);
    let futs = DebridServiceType::ALL.into_iter().map(|svc| {
        let dir = config_dir.clone();
        let key = keys.get(&svc).cloned().unwrap_or_default();
        async move {
            if key.is_empty() {
                DebridAccountStatus::disconnected(svc, None)
            } else {
                validate_key(&dir, svc, &key).await
            }
        }
    });
    join_all(futs).await
}

pub fn store_validated_key(
    config_dir: &PathBuf,
    service: DebridServiceType,
    trimmed_key: &str,
) -> Result<bool, String> {
    let mut keys = load_all_keys(config_dir);
    if trimmed_key.is_empty() {
        let removed = keys.remove(&service).is_some();
        save_all_keys(config_dir, &keys)?;
        Ok(removed)
    } else {
        keys.insert(service, trimmed_key.to_string());
        save_all_keys(config_dir, &keys)?;
        Ok(true)
    }
}

pub fn remove_key(config_dir: &PathBuf, service: DebridServiceType) -> Result<bool, String> {
    let mut keys = load_all_keys(config_dir);
    let removed = keys.remove(&service).is_some();
    save_all_keys(config_dir, &keys)?;
    Ok(removed)
}

async fn check_cached_for_service(
    client: &Client,
    service: DebridServiceType,
    api_key: &str,
    hashes: &[String],
) -> HashSet<String> {
    if api_key.trim().is_empty() || hashes.is_empty() {
        return HashSet::new();
    }
    let target: Vec<String> = hashes.iter().take(40).map(|h| h.to_lowercase()).collect();
    match service {
        DebridServiceType::TorBox => {
            let joined = target.join(",");
            let url = format!(
                "{TORBOX_BASE}/torrents/checkcached?hash={}&format=list&list_files=false",
                urlencoding::encode(&joined)
            );
            let Ok(resp) = client
                .get(&url)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
            else {
                return HashSet::new();
            };
            if !resp.status().is_success() {
                return HashSet::new();
            }
            resp.json::<Value>()
                .await
                .map(|v| parse_torbox_cached_json(&v))
                .unwrap_or_default()
        }
        DebridServiceType::Premiumize => {
            let mut query = format!("apikey={}", urlencoding::encode(api_key));
            for h in &target {
                let magnet = format!("magnet:?xt=urn:btih:{h}");
                query.push_str(&format!("&items[]={}", urlencoding::encode(&magnet)));
            }
            let url = format!("{PREMIUMIZE_BASE}/cache/check?{query}");
            let Ok(resp) = client.get(&url).send().await else {
                return HashSet::new();
            };
            if !resp.status().is_success() {
                return HashSet::new();
            }
            resp.json::<Value>()
                .await
                .map(|v| parse_premiumize_cached_json(&v, &target))
                .unwrap_or_default()
        }
        // Matches Android: RealDebridClient and AllDebridClient return emptySet() for checkCachedHashes
        DebridServiceType::RealDebrid | DebridServiceType::AllDebrid => HashSet::new(),
    }
}

/// Checks cached hashes across configured services in priority order:
/// TorBox, Real-Debrid, AllDebrid, Premiumize.
/// Returns map `lowercase_hash -> first matching DebridServiceType`.
pub async fn check_cached_hashes(
    config_dir: &PathBuf,
    hashes: Vec<String>,
) -> HashMap<String, DebridServiceType> {
    let keys = load_all_keys(config_dir);
    let configured: Vec<DebridServiceType> = DebridServiceType::ALL
        .into_iter()
        .filter(|s| keys.contains_key(s))
        .collect();
    if configured.is_empty() || hashes.is_empty() {
        return HashMap::new();
    }

    let mut dedup: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for h in hashes {
        let lower = h.trim().to_lowercase();
        if !lower.is_empty() && seen.insert(lower.clone()) {
            dedup.push(lower);
        }
    }
    if dedup.is_empty() {
        return HashMap::new();
    }

    let client = debrid_client();
    let futs = configured.iter().map(|&svc| {
        let c = client.clone();
        let key = keys[&svc].clone();
        let list = dedup.clone();
        async move { (svc, check_cached_for_service(&c, svc, &key, &list).await) }
    });
    let results: HashMap<DebridServiceType, HashSet<String>> = join_all(futs).await.into_iter().collect();

    let mut out = HashMap::new();
    for h in dedup {
        for &svc in &configured {
            if results.get(&svc).map(|s| s.contains(&h)).unwrap_or(false) {
                out.insert(h, svc);
                break;
            }
        }
    }
    out
}

async fn torbox_request_dl(
    client: &Client,
    api_key: &str,
    torrent_id: &str,
    file_id: &str,
) -> Option<String> {
    let url = format!(
        "{TORBOX_BASE}/torrents/requestdl?token={}&torrent_id={}&file_id={}&zip_link=false",
        urlencoding::encode(api_key),
        urlencoding::encode(torrent_id),
        urlencoding::encode(file_id)
    );
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let root: Value = resp.json().await.ok()?;
    root["data"]
        .as_str()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .map(|s| s.to_string())
}

async fn realdebrid_unrestrict(client: &Client, api_key: &str, link: &str) -> Option<String> {
    let resp = client
        .post(format!("{REAL_DEBRID_BASE}/unrestrict/link"))
        .header("Authorization", format!("Bearer {api_key}"))
        .form(&[("link", link)])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let root: Value = resp.json().await.ok()?;
    root["download"]
        .as_str()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .map(|s| s.to_string())
}

async fn alldebrid_unlock(client: &Client, api_key: &str, link: &str) -> Option<String> {
    let url = format!(
        "{ALL_DEBRID_BASE}/link/unlock?agent={ALL_DEBRID_AGENT}&apikey={}&link={}",
        urlencoding::encode(api_key),
        urlencoding::encode(link)
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let root: Value = resp.json().await.ok()?;
    root["data"]["link"]
        .as_str()
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .map(|s| s.to_string())
}

async fn resolve_with_service(
    client: &Client,
    service: DebridServiceType,
    api_key: &str,
    info_hash: &str,
    file_idx: Option<usize>,
) -> Option<String> {
    let magnet = format!("magnet:?xt=urn:btih:{info_hash}");
    match service {
        DebridServiceType::TorBox => {
            let (ct, body) = build_multipart_form(&[
                ("magnet", &magnet),
                ("seed", "1"),
                ("allow_zip", "false"),
            ]);
            let resp = client
                .post(format!("{TORBOX_BASE}/torrents/createtorrent"))
                .header("Authorization", format!("Bearer {api_key}"))
                .header("Content-Type", ct)
                .body(body)
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let torrent_id = root["data"]["torrent_id"].as_i64()?;

            let list_resp = client
                .get(format!("{TORBOX_BASE}/torrents/mylist?id={torrent_id}&bypass_cache=true"))
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
                .ok()?;
            if !list_resp.status().is_success() {
                return None;
            }
            let list_root: Value = list_resp.json().await.ok()?;
            let data_obj = match &list_root["data"] {
                Value::Object(_) => &list_root["data"],
                Value::Array(arr) => arr.first()?,
                _ => return None,
            };
            let files = data_obj["files"].as_array()?;
            if files.is_empty() {
                return None;
            }
            let chosen = if let Some(idx) = file_idx.filter(|&i| i < files.len()) {
                &files[idx]
            } else {
                files
                    .iter()
                    .filter(|f| is_video_name(f["name"].as_str().unwrap_or("")))
                    .max_by_key(|f| f["size"].as_u64().unwrap_or(0))
                    .or_else(|| files.iter().max_by_key(|f| f["size"].as_u64().unwrap_or(0)))?
            };
            let file_id = chosen["id"].as_i64()?;
            torbox_request_dl(client, api_key, &torrent_id.to_string(), &file_id.to_string()).await
        }
        DebridServiceType::RealDebrid => {
            let add_resp = client
                .post(format!("{REAL_DEBRID_BASE}/torrents/addMagnet"))
                .header("Authorization", format!("Bearer {api_key}"))
                .form(&[("magnet", magnet.as_str())])
                .send()
                .await
                .ok()?;
            if !add_resp.status().is_success() {
                return None;
            }
            let add_root: Value = add_resp.json().await.ok()?;
            let torrent_id = add_root["id"].as_str()?;

            let files_arg = file_idx
                .map(|i| (i + 1).to_string())
                .unwrap_or_else(|| "all".to_string());
            let _ = client
                .post(format!("{REAL_DEBRID_BASE}/torrents/selectFiles/{torrent_id}"))
                .header("Authorization", format!("Bearer {api_key}"))
                .form(&[("files", files_arg.as_str())])
                .send()
                .await;

            let info_resp = client
                .get(format!("{REAL_DEBRID_BASE}/torrents/info/{torrent_id}"))
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
                .ok()?;
            if !info_resp.status().is_success() {
                return None;
            }
            let info_root: Value = info_resp.json().await.ok()?;
            let raw_link = info_root["links"].as_array()?.first()?.as_str()?;
            realdebrid_unrestrict(client, api_key, raw_link).await
        }
        DebridServiceType::AllDebrid => {
            let up_url = format!(
                "{ALL_DEBRID_BASE}/magnet/upload?agent={ALL_DEBRID_AGENT}&apikey={}&magnets[]={}",
                urlencoding::encode(api_key),
                urlencoding::encode(&magnet)
            );
            let up_resp = client.get(&up_url).send().await.ok()?;
            if !up_resp.status().is_success() {
                return None;
            }
            let up_root: Value = up_resp.json().await.ok()?;
            let magnet_id = up_root["data"]["magnets"]
                .as_array()?
                .first()?
                .get("id")
                .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))?;

            let st_url = format!(
                "{ALL_DEBRID_BASE}/magnet/status?agent={ALL_DEBRID_AGENT}&apikey={}&id={}",
                urlencoding::encode(api_key),
                urlencoding::encode(&magnet_id)
            );
            let st_resp = client.get(&st_url).send().await.ok()?;
            if !st_resp.status().is_success() {
                return None;
            }
            let st_root: Value = st_resp.json().await.ok()?;
            let links = st_root["data"]["magnets"]["links"].as_array()?;
            let chosen = if let Some(idx) = file_idx.filter(|&i| i < links.len()) {
                &links[idx]
            } else {
                links
                    .iter()
                    .max_by_key(|l| l["size"].as_u64().unwrap_or(0))?
            };
            let locked_link = chosen["link"].as_str()?;
            alldebrid_unlock(client, api_key, locked_link).await
        }
        DebridServiceType::Premiumize => {
            let resp = client
                .post(format!("{PREMIUMIZE_BASE}/transfer/directdl"))
                .form(&[("apikey", api_key), ("src", magnet.as_str())])
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let content = root["content"].as_array()?;
            let chosen = if let Some(idx) = file_idx.filter(|&i| i < content.len()) {
                &content[idx]
            } else {
                content
                    .iter()
                    .filter(|c| is_video_name(c["path"].as_str().unwrap_or("")))
                    .max_by_key(|c| c["size"].as_u64().unwrap_or(0))
                    .or_else(|| content.iter().max_by_key(|c| c["size"].as_u64().unwrap_or(0)))?
            };
            chosen["stream_link"]
                .as_str()
                .or_else(|| chosen["link"].as_str())
                .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
                .map(|s| s.to_string())
        }
    }
}

pub async fn resolve_info_hash(
    config_dir: &PathBuf,
    info_hash: &str,
    file_idx: Option<usize>,
    preferred_service: Option<DebridServiceType>,
) -> Option<String> {
    let hash = info_hash.trim().to_lowercase();
    if hash.is_empty() {
        return None;
    }
    let keys = load_all_keys(config_dir);
    let mut order: Vec<DebridServiceType> = Vec::new();
    if let Some(pref) = preferred_service {
        if keys.contains_key(&pref) {
            order.push(pref);
        }
    }
    for svc in DebridServiceType::ALL {
        if keys.contains_key(&svc) && !order.contains(&svc) {
            order.push(svc);
        }
    }
    if order.is_empty() {
        return None;
    }

    let client = debrid_client();
    for svc in order {
        if let Some(url) = resolve_with_service(&client, svc, &keys[&svc], &hash, file_idx).await {
            if url.starts_with("https://") || url.starts_with("http://") {
                return Some(url);
            }
        }
    }
    None
}

async fn cloud_list_for_service(
    client: &Client,
    service: DebridServiceType,
    api_key: &str,
) -> Vec<(DebridCloudItem, CloudResolveMeta)> {
    let mut out = Vec::new();
    match service {
        DebridServiceType::TorBox => {
            let Ok(resp) = client
                .get(format!("{TORBOX_BASE}/torrents/mylist?bypass_cache=true"))
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
            else {
                return out;
            };
            if !resp.status().is_success() {
                return out;
            }
            let Ok(root) = resp.json::<Value>().await else {
                return out;
            };
            let Some(arr) = root["data"].as_array() else {
                return out;
            };
            for obj in arr {
                let Some(id) = obj["id"]
                    .as_i64()
                    .map(|n| n.to_string())
                    .or_else(|| obj["id"].as_str().map(|s| s.to_string()))
                else {
                    continue;
                };
                let name = obj["name"].as_str().unwrap_or("TorBox Item").to_string();
                let size = obj["size"].as_u64();
                let status = obj["download_state"]
                    .as_str()
                    .unwrap_or("ready")
                    .to_string();
                let progress_percent = obj["progress"]
                    .as_f64()
                    .or_else(|| obj["progress"].as_str().and_then(|s| s.parse::<f64>().ok()))
                    .map(|p| {
                        let pct = if p <= 1.0 { p * 100.0 } else { p };
                        pct.clamp(0.0, 100.0) as u8
                    });
                let files = obj["files"].as_array();
                let main_file = files.and_then(|fs| {
                    fs.iter()
                        .filter(|f| is_video_name(f["name"].as_str().unwrap_or("")))
                        .max_by_key(|f| f["size"].as_u64().unwrap_or(0))
                        .or_else(|| fs.first())
                });
                let file_id = main_file.and_then(|f| {
                    f["id"]
                        .as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| f["id"].as_str().map(|s| s.to_string()))
                });
                let ready = !is_uncached_or_queued(&status, progress_percent);
                out.push((
                    DebridCloudItem {
                        service,
                        id,
                        name,
                        size,
                        status,
                        progress_percent,
                        ready,
                    },
                    CloudResolveMeta {
                        file_id,
                        download_url: None,
                    },
                ));
            }
        }
        DebridServiceType::RealDebrid => {
            // 1. Active/uncached torrents
            if let Ok(resp) = client
                .get(format!("{REAL_DEBRID_BASE}/torrents?limit=25"))
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(Value::Array(arr)) = resp.json::<Value>().await {
                        for obj in arr {
                            let Some(id) = obj["id"].as_str() else {
                                continue;
                            };
                            let name = obj["filename"]
                                .as_str()
                                .unwrap_or("Real-Debrid Torrent")
                                .to_string();
                            let status = obj["status"].as_str().unwrap_or("queued").to_string();
                            let progress_percent =
                                obj["progress"].as_f64().map(|p| p.clamp(0.0, 100.0) as u8);
                            let size = obj["bytes"].as_u64();
                            if !status.eq_ignore_ascii_case("downloaded")
                                || progress_percent.map(|p| p < 100).unwrap_or(false)
                            {
                                let ready = !is_uncached_or_queued(&status, progress_percent);
                                out.push((
                                    DebridCloudItem {
                                        service,
                                        id: format!("torrent_{id}"),
                                        name,
                                        size,
                                        status,
                                        progress_percent,
                                        ready,
                                    },
                                    CloudResolveMeta {
                                        file_id: None,
                                        download_url: None,
                                    },
                                ));
                            }
                        }
                    }
                }
            }
            // 2. Ready downloads
            if let Ok(resp) = client
                .get(format!("{REAL_DEBRID_BASE}/downloads?limit=40"))
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(Value::Array(arr)) = resp.json::<Value>().await {
                        for obj in arr {
                            let Some(id) = obj["id"].as_str() else {
                                continue;
                            };
                            let name = obj["filename"]
                                .as_str()
                                .unwrap_or("Real-Debrid File")
                                .to_string();
                            let download_url = obj["download"].as_str().map(|s| s.to_string());
                            let size = obj["filesize"].as_u64();
                            out.push((
                                DebridCloudItem {
                                    service,
                                    id: id.to_string(),
                                    name,
                                    size,
                                    status: "downloaded".to_string(),
                                    progress_percent: Some(100),
                                    ready: true,
                                },
                                CloudResolveMeta {
                                    file_id: None,
                                    download_url,
                                },
                            ));
                        }
                    }
                }
            }
        }
        DebridServiceType::AllDebrid => {
            let url = format!(
                "{ALL_DEBRID_BASE}/user/links?agent={ALL_DEBRID_AGENT}&apikey={}",
                urlencoding::encode(api_key)
            );
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(root) = resp.json::<Value>().await {
                        if let Some(arr) = root["data"]["links"].as_array() {
                            for (idx, obj) in arr.iter().enumerate() {
                                let Some(link) = obj["link"].as_str() else {
                                    continue;
                                };
                                let name = obj["filename"]
                                    .as_str()
                                    .unwrap_or("AllDebrid Link")
                                    .to_string();
                                let size = obj["size"].as_u64();
                                out.push((
                                    DebridCloudItem {
                                        service,
                                        id: format!("ad_{idx}"),
                                        name,
                                        size,
                                        status: "saved".to_string(),
                                        progress_percent: None,
                                        ready: true,
                                    },
                                    CloudResolveMeta {
                                        file_id: None,
                                        download_url: Some(link.to_string()),
                                    },
                                ));
                            }
                        }
                    }
                }
            }
        }
        DebridServiceType::Premiumize => {
            let url = format!(
                "{PREMIUMIZE_BASE}/item/listall?apikey={}",
                urlencoding::encode(api_key)
            );
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(root) = resp.json::<Value>().await {
                        if let Some(arr) = root["files"].as_array() {
                            for obj in arr {
                                let Some(name) = obj["name"].as_str() else {
                                    continue;
                                };
                                if !is_video_name(name) {
                                    continue;
                                }
                                let id = obj["id"].as_str().unwrap_or(name).to_string();
                                let size = obj["size"].as_u64();
                                out.push((
                                    DebridCloudItem {
                                        service,
                                        id,
                                        name: name.to_string(),
                                        size,
                                        status: "cloud".to_string(),
                                        progress_percent: None,
                                        ready: true,
                                    },
                                    CloudResolveMeta {
                                        file_id: None,
                                        download_url: None,
                                    },
                                ));
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

pub async fn get_all_cloud_items(config_dir: &PathBuf) -> Vec<DebridCloudItem> {
    let keys = load_all_keys(config_dir);
    let configured: Vec<DebridServiceType> = DebridServiceType::ALL
        .into_iter()
        .filter(|s| keys.contains_key(s))
        .collect();
    if configured.is_empty() {
        return Vec::new();
    }
    let client = debrid_client();
    let futs = configured.into_iter().map(|svc| {
        let c = client.clone();
        let key = keys[&svc].clone();
        async move { cloud_list_for_service(&c, svc, &key).await }
    });
    let batches = join_all(futs).await;

    let mut items = Vec::new();
    if let Ok(mut cache) = cloud_meta_cache().lock() {
        cache.clear();
        for batch in batches {
            for (item, meta) in batch {
                cache.insert((item.service, item.id.clone()), meta);
                items.push(item);
            }
        }
    } else {
        for batch in batches {
            for (item, _) in batch {
                items.push(item);
            }
        }
    }
    items
}

pub async fn get_cloud_item_url(
    config_dir: &PathBuf,
    service: DebridServiceType,
    item_id: &str,
) -> Option<String> {
    let keys = load_all_keys(config_dir);
    let api_key = keys.get(&service)?;
    let client = debrid_client();

    let mut meta = cloud_meta_cache()
        .lock()
        .ok()
        .and_then(|c| c.get(&(service, item_id.to_string())).cloned());

    if meta.is_none() && service != DebridServiceType::Premiumize {
        let refreshed = cloud_list_for_service(&client, service, api_key).await;
        if let Ok(mut cache) = cloud_meta_cache().lock() {
            for (it, m) in refreshed {
                cache.insert((it.service, it.id), m);
            }
            meta = cache.get(&(service, item_id.to_string())).cloned();
        }
    }

    match service {
        DebridServiceType::TorBox => {
            let m = meta?;
            if let Some(u) = m.download_url {
                return Some(u);
            }
            let file_id = m.file_id?;
            torbox_request_dl(&client, api_key, item_id, &file_id).await
        }
        DebridServiceType::RealDebrid => meta?.download_url,
        DebridServiceType::AllDebrid => {
            let raw = meta?.download_url?;
            alldebrid_unlock(&client, api_key, &raw).await.or(Some(raw))
        }
        DebridServiceType::Premiumize => {
            let url = format!(
                "{PREMIUMIZE_BASE}/item/details?apikey={}&id={}",
                urlencoding::encode(api_key),
                urlencoding::encode(item_id)
            );
            let resp = client.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let obj: Value = resp.json().await.ok()?;
            obj["stream_link"]
                .as_str()
                .or_else(|| obj["link"].as_str())
                .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
                .map(|s| s.to_string())
        }
    }
}

#[cfg(test)]
mod debrid_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn status_helper_parses_iso_epoch_s_ms_and_expiring_soon() {
        // Reference "now": 2026-06-01T00:00:00Z
        let now_ms = parse_expiry_millis("2026-06-01T00:00:00Z").expect("now");

        // ISO-8601 Z (5 days remaining -> expiring soon)
        let d_iso = days_remaining(Some("2026-06-06T00:00:00Z"), now_ms);
        assert_eq!(d_iso, Some(5));
        assert!(is_expiring_soon(d_iso));

        // ISO-8601 with fractional > 3 digits & timezone offset (+00:00)
        let d_frac = days_remaining(Some("2026-06-20T12:00:00.123456+00:00"), now_ms);
        assert_eq!(d_frac, Some(19));
        assert!(!is_expiring_soon(d_frac));

        // Epoch seconds (3 days remaining)
        let epoch_s = ((now_ms + 3 * DAY_MS) / 1000).to_string();
        assert_eq!(days_remaining(Some(&epoch_s), now_ms), Some(3));
        assert!(is_expiring_soon(days_remaining(Some(&epoch_s), now_ms)));

        // Epoch milliseconds (expired 2 days ago -> -2)
        let epoch_ms = (now_ms - 2 * DAY_MS).to_string();
        assert_eq!(days_remaining(Some(&epoch_ms), now_ms), Some(-2));
        assert!(is_expiring_soon(days_remaining(Some(&epoch_ms), now_ms)));

        // Plain date yyyy-MM-dd
        assert_eq!(days_remaining(Some("2026-06-08"), now_ms), Some(7));
        assert!(is_expiring_soon(Some(7)));
        assert!(!is_expiring_soon(Some(8)));
        assert_eq!(days_remaining(Some("not-a-date"), now_ms), None);
    }

    #[test]
    fn status_helper_partitions_queue_vs_ready() {
        let items = vec![
            DebridCloudItem {
                service: DebridServiceType::TorBox,
                id: "1".into(),
                name: "Ready Item".into(),
                size: Some(100),
                status: "cached".into(),
                progress_percent: Some(100),
                ready: true,
            },
            DebridCloudItem {
                service: DebridServiceType::TorBox,
                id: "2".into(),
                name: "Progress 50".into(),
                size: Some(100),
                status: "ready".into(),
                progress_percent: Some(50),
                ready: false,
            },
            DebridCloudItem {
                service: DebridServiceType::RealDebrid,
                id: "3".into(),
                name: "Downloading".into(),
                size: Some(100),
                status: "downloading".into(),
                progress_percent: None,
                ready: false,
            },
            DebridCloudItem {
                service: DebridServiceType::RealDebrid,
                id: "4".into(),
                name: "Dead".into(),
                size: Some(100),
                status: "dead".into(),
                progress_percent: None,
                ready: false,
            },
            DebridCloudItem {
                service: DebridServiceType::Premiumize,
                id: "5".into(),
                name: "Cloud Video".into(),
                size: Some(100),
                status: "cloud".into(),
                progress_percent: None,
                ready: true,
            },
        ];
        let (queued, ready) = partition_cloud_items(items);
        let q_ids: Vec<&str> = queued.iter().map(|i| i.id.as_str()).collect();
        let r_ids: Vec<&str> = ready.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(q_ids, vec!["2", "3", "4"]);
        assert_eq!(r_ids, vec!["1", "5"]);
    }

    #[test]
    fn scrub_debrid_error_removes_all_keys() {
        let k1 = "tb_dummy_key_123";
        let k2 = "pm_dummy+key/456";
        let err = format!(
            "HTTP error for https://example.invalid?apikey={}&token={k1}",
            urlencoding::encode(k2)
        );
        let scrubbed = scrub_debrid_error(&err, &[k1, k2]);
        assert!(!scrubbed.contains(k1));
        assert!(!scrubbed.contains(k2));
        assert!(!scrubbed.contains(urlencoding::encode(k2).as_ref()));
        assert!(scrubbed.contains("[REDACTED]"));
    }

    #[test]
    fn provider_response_parsers_handle_fixture_json() {
        // TorBox user + cached
        let tb_user = parse_torbox_user_json(&json!({
            "success": true,
            "data": { "email": "u@example.invalid", "plan": 2, "premium_expires_at": "2030-01-01T00:00:00Z" }
        }));
        assert!(tb_user.connected);
        assert_eq!(tb_user.plan.as_deref(), Some("Pro"));
        let tb_cached = parse_torbox_cached_json(&json!({
            "data": [{ "hash": "AABBCC" }, { "hash": "ddeeff" }]
        }));
        assert!(tb_cached.contains("aabbcc"));
        assert!(tb_cached.contains("ddeeff"));

        // Real-Debrid user
        let rd_user = parse_realdebrid_user_json(&json!({
            "username": "rd_user", "type": "premium", "expiration": "2030-05-01T00:00:00.000Z"
        }));
        assert!(rd_user.connected);
        assert_eq!(rd_user.plan.as_deref(), Some("Premium"));

        // AllDebrid user
        let ad_user = parse_alldebrid_user_json(&json!({
            "status": "success",
            "data": { "user": { "username": "ad_user", "isPremium": true, "premiumUntil": 1900000000 } }
        }));
        assert!(ad_user.connected);
        assert_eq!(ad_user.username.as_deref(), Some("ad_user"));

        // Premiumize user + cached
        let pm_user = parse_premiumize_user_json(&json!({
            "status": "success", "customer_id": "pm_42", "premium_until": 1900000000
        }));
        assert!(pm_user.connected);
        assert_eq!(pm_user.username.as_deref(), Some("pm_42"));
        let pm_cached = parse_premiumize_cached_json(
            &json!({ "response": [true, false, true] }),
            &["H1".into(), "H2".into(), "H3".into()],
        );
        assert!(pm_cached.contains("h1"));
        assert!(!pm_cached.contains("h2"));
        assert!(pm_cached.contains("h3"));
    }

    #[test]
    fn dpapi_round_trip_for_debrid_keys() {
        let dir = std::env::temp_dir().join(format!(
            "quern_debrid_dpapi_{}_{}",
            std::process::id(),
            now_ms()
        ));
        let _ = fs::create_dir_all(&dir);
        let mut map = HashMap::new();
        map.insert(DebridServiceType::TorBox, "dummy_tb_key".to_string());
        map.insert(DebridServiceType::RealDebrid, "dummy_rd_key".to_string());
        save_all_keys(&dir, &map).expect("save");

        let raw = fs::read_to_string(keys_file_path(&dir)).expect("read");
        assert!(raw.starts_with("dpapi-v1."));
        assert!(!raw.contains("dummy_tb_key"));

        let loaded = load_all_keys(&dir);
        assert_eq!(loaded.get(&DebridServiceType::TorBox).map(String::as_str), Some("dummy_tb_key"));
        assert_eq!(loaded.get(&DebridServiceType::RealDebrid).map(String::as_str), Some("dummy_rd_key"));
        clear_all_keys(&dir);
        assert!(load_all_keys(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
