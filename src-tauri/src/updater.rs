use reqwest::header::{ACCEPT, ACCEPT_ENCODING, LOCATION};
use reqwest::redirect::Policy as RedirectPolicy;
use reqwest::{Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const RELEASES_API_URL: &str =
    "https://api.github.com/repos/ShadowStudioApps/Quern-Windows/releases";
const OFFICIAL_DOWNLOAD_PREFIX: &str =
    "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/";
const USER_AGENT: &str = "Quern-Windows";
pub const AUTO_CHECK_INTERVAL_MS: u64 = 12 * 60 * 60 * 1000;
const UPDATES_DIR_NAME: &str = "updates";
const STATE_FILE_NAME: &str = "update_state.json";
const MAX_REDIRECTS: usize = 5;
const MAX_RELEASE_NOTES_ENTRIES: usize = 10;
const DOWNLOAD_PROGRESS_INTERVAL_MS: u64 = 120;
const UPDATE_PROGRESS_EVENT: &str = "update://progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNotesEntry {
    pub version: String,
    pub published_date_text: String,
    pub release_notes: String,
    pub is_prerelease: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNotesPayload {
    pub version: String,
    pub entries: Vec<ReleaseNotesEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    pub tag_name: String,
    pub published_at_iso: String,
    pub published_date_text: String,
    pub release_notes: String,
    pub asset_name: String,
    pub download_url: String,
    pub asset_size_bytes: u64,
    #[serde(default)]
    pub sha256_digest: Option<String>,
    pub is_prerelease: bool,
    #[serde(default)]
    pub newer_releases: Vec<ReleaseNotesEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateManualResult {
    UpToDate,
    UpdateFound,
    FailedRateLimit,
    FailedNetwork,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum UpdateDownloadPhase {
    #[default]
    Idle,
    Downloading,
    Ready,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateErrorKind {
    DownloadFailed,
    SizeMismatch,
    DigestMismatch,
    InvalidHost,
    InstallerUnavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressSnapshot {
    pub phase: UpdateDownloadPhase,
    pub version: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub progress: f32,
    pub installer_path: Option<String>,
    pub error_kind: Option<UpdateErrorKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicUpdateState {
    pub current_version: String,
    pub channel: UpdateChannel,
    pub show_whats_new_after_update: bool,
    pub checking: bool,
    pub available: Option<AvailableUpdate>,
    pub dismissed_version: String,
    pub last_checked_at_ms: u64,
    pub manual_result: Option<UpdateManualResult>,
    pub pending_post_update: Option<ReleaseNotesPayload>,
    pub download: UpdateProgressSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedUpdateStore {
    #[serde(default)]
    channel: UpdateChannel,
    #[serde(default = "default_true")]
    show_whats_new_after_update: bool,
    #[serde(default)]
    last_checked_at_ms: u64,
    #[serde(default)]
    last_checked_channel: Option<UpdateChannel>,
    #[serde(default)]
    dismissed_version: String,
    #[serde(default)]
    cached_available: Option<AvailableUpdate>,
    #[serde(default)]
    last_run_version: String,
    #[serde(default)]
    pending_post_update: Option<ReleaseNotesPayload>,
}

fn default_true() -> bool {
    true
}

impl Default for PersistedUpdateStore {
    fn default() -> Self {
        Self {
            channel: UpdateChannel::Stable,
            show_whats_new_after_update: true,
            last_checked_at_ms: 0,
            last_checked_channel: None,
            dismissed_version: String::new(),
            cached_available: None,
            last_run_version: String::new(),
            pending_post_update: None,
        }
    }
}

#[derive(Default)]
struct RuntimeUpdaterState {
    checking: bool,
    manual_result: Option<UpdateManualResult>,
    download: UpdateProgressSnapshot,
    cancel_flag: Option<Arc<AtomicBool>>,
    active_names: HashSet<String>,
}

static RUNTIME: OnceLock<Mutex<RuntimeUpdaterState>> = OnceLock::new();

fn runtime() -> &'static Mutex<RuntimeUpdaterState> {
    RUNTIME.get_or_init(|| Mutex::new(RuntimeUpdaterState::default()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn store_path(dir: &Path) -> PathBuf {
    dir.join(STATE_FILE_NAME)
}

fn updates_dir(dir: &Path) -> PathBuf {
    dir.join(UPDATES_DIR_NAME)
}

fn load_store(dir: &Path) -> PersistedUpdateStore {
    let path = store_path(dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_store(dir: &Path, store: &PersistedUpdateStore) {
    let _ = fs::create_dir_all(dir);
    let path = store_path(dir);
    let tmp = dir.join(format!("{STATE_FILE_NAME}.tmp"));
    if let Ok(raw) = serde_json::to_string_pretty(store) {
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

// ---------------------------------------------------------------------------
// Pure semantic version, tag, asset, host & digest helpers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
}

impl SemVer {
    fn core_string(self) -> String {
        format!("{}.{}.{}", self.major, self.minor, self.patch)
    }
}

/// Parses `"X.Y.Z"` or `"vX.Y.Z"` / `"VX.Y.Z"` (no prerelease/build suffix).
pub fn parse_semver(raw: &str) -> Option<SemVer> {
    let s = raw
        .trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or(raw.trim());
    let mut parts = s.split('.');
    let major = parse_numeric_part(parts.next()?)?;
    let minor = parse_numeric_part(parts.next()?)?;
    let patch = parse_numeric_part(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some(SemVer {
        major,
        minor,
        patch,
    })
}

/// Strict GitHub release tag check: must match `^v\d+\.\d+\.\d+$`.
pub fn parse_release_tag(tag: &str) -> Option<SemVer> {
    let trimmed = tag.trim();
    let rest = trimmed.strip_prefix('v')?;
    let mut parts = rest.split('.');
    let major = parse_numeric_part(parts.next()?)?;
    let minor = parse_numeric_part(parts.next()?)?;
    let patch = parse_numeric_part(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some(SemVer {
        major,
        minor,
        patch,
    })
}

fn parse_numeric_part(p: &str) -> Option<u64> {
    if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    p.parse::<u64>().ok()
}

pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    match (parse_semver(candidate), parse_semver(current)) {
        (Some(c), Some(cur)) => c > cur,
        _ => false,
    }
}

/// Matches `/^Quern-Windows-v\d+\.\d+\.\d+-setup\.exe$/` and returns the `"X.Y.Z"` core version.
pub fn match_setup_asset_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    let rest = trimmed.strip_prefix("Quern-Windows-v")?;
    let core = rest.strip_suffix("-setup.exe")?;
    let sv = parse_semver(core)?;
    // Reject anything like leading `+` or whitespace; parse_semver only allows digits and dots.
    if core.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        Some(sv.core_string())
    } else {
        None
    }
}

/// Allows HTTPS URLs pointing strictly to `github.com`, `*.github.com`,
/// `githubusercontent.com`, or `*.githubusercontent.com` with no userinfo or custom port.
pub fn is_allowed_update_host(raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url.trim()) else {
        return false;
    };
    if url.scheme() != "https" {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if let Some(port) = url.port() {
        if port != 443 {
            return false;
        }
    }
    let Some(host_str) = url.host_str() else {
        return false;
    };
    let host = host_str.to_ascii_lowercase();
    host == "github.com"
        || host.ends_with(".github.com")
        || host == "githubusercontent.com"
        || host.ends_with(".githubusercontent.com")
}

/// Parses GitHub asset digest format `"sha256:<64 hex chars>"`.
pub fn parse_sha256_digest(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let (algo, hex) = trimmed.split_once(':')?;
    if !algo.eq_ignore_ascii_case("sha256") {
        return None;
    }
    let hex_clean = hex.trim().to_ascii_lowercase();
    if hex_clean.len() == 64 && hex_clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex_clean)
    } else {
        None
    }
}

pub fn is_check_due(
    last_checked_at_ms: u64,
    last_checked_channel: Option<UpdateChannel>,
    channel: UpdateChannel,
    now_ms: u64,
) -> bool {
    if last_checked_channel != Some(channel) {
        return true;
    }
    if last_checked_at_ms == 0 || now_ms < last_checked_at_ms {
        return true;
    }
    now_ms.saturating_sub(last_checked_at_ms) >= AUTO_CHECK_INTERVAL_MS
}

pub fn select_available_update(
    raw_json: &str,
    channel: UpdateChannel,
    current_version: &str,
) -> Option<AvailableUpdate> {
    let current_sv = parse_semver(current_version)?;
    let arr = serde_json::from_str::<serde_json::Value>(raw_json)
        .ok()?
        .as_array()?
        .clone();

    let mut best: Option<(SemVer, AvailableUpdate)> = None;
    let mut newer_entries: Vec<(SemVer, ReleaseNotesEntry)> = Vec::new();

    for el in &arr {
        let Some(obj) = el.as_object() else {
            continue;
        };
        if obj.get("draft").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let prerelease = obj
            .get("prerelease")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if channel == UpdateChannel::Stable && prerelease {
            continue;
        }

        let tag_name = obj
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let Some(release_sv) = parse_release_tag(tag_name) else {
            continue;
        };
        if release_sv <= current_sv {
            continue;
        }

        let published_iso = obj
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let date_text = published_iso
            .split('T')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(&published_iso)
            .to_string();
        let notes = obj
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let version = release_sv.core_string();

        newer_entries.push((
            release_sv,
            ReleaseNotesEntry {
                version: version.clone(),
                published_date_text: date_text.clone(),
                release_notes: notes.clone(),
                is_prerelease: prerelease,
            },
        ));

        let Some(assets) = obj.get("assets").and_then(|v| v.as_array()) else {
            continue;
        };
        let matched_asset = assets.iter().find_map(|asset_val| {
            let asset = asset_val.as_object()?;
            let name = asset.get("name")?.as_str()?.trim();
            let core = match_setup_asset_name(name)?;
            if core != version {
                return None;
            }
            let url = asset.get("browser_download_url")?.as_str()?.trim();
            if !url.starts_with(OFFICIAL_DOWNLOAD_PREFIX) || !is_allowed_update_host(url) {
                return None;
            }
            let size = asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let digest = asset
                .get("digest")
                .and_then(|v| v.as_str())
                .and_then(parse_sha256_digest);
            Some((name.to_string(), url.to_string(), size, digest))
        });

        let Some((asset_name, download_url, asset_size_bytes, sha256_digest)) = matched_asset
        else {
            continue;
        };

        let candidate = AvailableUpdate {
            version,
            tag_name: tag_name.to_string(),
            published_at_iso: published_iso,
            published_date_text: date_text,
            release_notes: notes,
            asset_name,
            download_url,
            asset_size_bytes,
            sha256_digest,
            is_prerelease: prerelease,
            newer_releases: Vec::new(),
        };

        if best.as_ref().is_none_or(|(sv, _)| release_sv > *sv) {
            best = Some((release_sv, candidate));
        }
    }

    let (best_sv, mut best_update) = best?;
    newer_entries.retain(|(sv, _)| *sv <= best_sv);
    newer_entries.sort_by(|a, b| b.0.cmp(&a.0));
    let mut seen = HashSet::new();
    let mut ordered_notes = Vec::new();
    for (_, entry) in newer_entries {
        if seen.insert(entry.version.clone()) {
            ordered_notes.push(entry);
            if ordered_notes.len() >= MAX_RELEASE_NOTES_ENTRIES {
                break;
            }
        }
    }
    best_update.newer_releases = ordered_notes;
    Some(best_update)
}

fn sha256_file_hex(path: &Path) -> Result<String, UpdateErrorKind> {
    let mut file = File::open(path).map_err(|_| UpdateErrorKind::DownloadFailed)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| UpdateErrorKind::DownloadFailed)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

/// Verifies file size (if `expected_size > 0`) and optional SHA-256 hex digest.
/// Deletes `path` on mismatch or unreadable empty file.
pub fn verify_file_integrity(
    path: &Path,
    expected_size: u64,
    expected_sha256: Option<&str>,
) -> Result<(), UpdateErrorKind> {
    let Ok(meta) = fs::metadata(path) else {
        return Err(UpdateErrorKind::DownloadFailed);
    };
    if !meta.is_file() || meta.len() == 0 {
        let _ = fs::remove_file(path);
        return Err(UpdateErrorKind::SizeMismatch);
    }
    if expected_size > 0 && meta.len() != expected_size {
        let _ = fs::remove_file(path);
        return Err(UpdateErrorKind::SizeMismatch);
    }
    if let Some(expected_hex) = expected_sha256 {
        let actual_hex = match sha256_file_hex(path) {
            Ok(h) => h,
            Err(e) => {
                let _ = fs::remove_file(path);
                return Err(e);
            }
        };
        if !actual_hex.eq_ignore_ascii_case(expected_hex.trim()) {
            let _ = fs::remove_file(path);
            return Err(UpdateErrorKind::DigestMismatch);
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Lifecycle & state snapshot
// ---------------------------------------------------------------------------

fn build_public_state(dir: &Path, current_version: &str) -> PublicUpdateState {
    let store = load_store(dir);
    let rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
    let available = store
        .cached_available
        .filter(|u| is_newer_version(&u.version, current_version));
    let pending_post_update = if store.show_whats_new_after_update {
        store.pending_post_update
    } else {
        None
    };
    PublicUpdateState {
        current_version: current_version.to_string(),
        channel: store.channel,
        show_whats_new_after_update: store.show_whats_new_after_update,
        checking: rt.checking,
        available,
        dismissed_version: store.dismissed_version,
        last_checked_at_ms: store.last_checked_at_ms,
        manual_result: rt.manual_result,
        pending_post_update,
        download: rt.download.clone(),
    }
}

pub fn get_public_state(dir: &Path, current_version: &str) -> PublicUpdateState {
    build_public_state(dir, current_version)
}

/// Runs once on startup: detects fresh install vs upgrade, keeps/clears post-update
/// notes, and removes stale installers / `.part` files.
pub fn on_app_launch(dir: &Path, current_version: &str) {
    let mut store = load_store(dir);
    if store.last_run_version.is_empty() {
        // Fresh install: never show post-update "What's new".
        store.last_run_version = current_version.to_string();
        store.pending_post_update = None;
    } else if store.last_run_version != current_version {
        let upgraded = is_newer_version(current_version, &store.last_run_version);
        store.last_run_version = current_version.to_string();
        if !upgraded || !store.show_whats_new_after_update {
            store.pending_post_update = None;
        } else if let Some(pending) = &store.pending_post_update {
            // Show only if notes were saved for a version <= current (matching target or upgrade).
            if parse_semver(&pending.version).is_none()
                || parse_semver(&pending.version) > parse_semver(current_version)
            {
                store.pending_post_update = None;
            }
        }
    }

    if let Some(avail) = &store.cached_available {
        if !is_newer_version(&avail.version, current_version) {
            store.cached_available = None;
        }
    }

    save_store(dir, &store);
    cleanup_stale_installers(dir, current_version);
}

fn cleanup_stale_installers(dir: &Path, current_version: &str) {
    let udir = updates_dir(dir);
    if !udir.is_dir() {
        return;
    }
    let Some(cur_sv) = parse_semver(current_version) else {
        return;
    };
    let active_names = runtime()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .active_names
        .clone();
    if let Ok(entries) = fs::read_dir(&udir) {
        for entry in entries.flatten() {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if active_names.contains(&file_name) {
                continue;
            }
            if file_name.ends_with(".part") {
                let _ = fs::remove_file(entry.path());
                continue;
            }
            let file_sv = match_setup_asset_name(&file_name).and_then(|c| parse_semver(&c));
            if file_sv.is_none_or(|sv| sv <= cur_sv) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

pub fn set_channel(dir: &Path, current_version: &str, channel: UpdateChannel) -> PublicUpdateState {
    let mut store = load_store(dir);
    if store.channel != channel {
        store.channel = channel;
        // Clear cached update when switching from BETA to STABLE if cached update is prerelease.
        if channel == UpdateChannel::Stable
            && store
                .cached_available
                .as_ref()
                .is_some_and(|u| u.is_prerelease)
        {
            store.cached_available = None;
        }
        save_store(dir, &store);
    }
    {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.manual_result = None;
    }
    build_public_state(dir, current_version)
}

pub fn set_show_whats_new_after_update(
    dir: &Path,
    current_version: &str,
    enabled: bool,
) -> PublicUpdateState {
    let mut store = load_store(dir);
    store.show_whats_new_after_update = enabled;
    if !enabled {
        store.pending_post_update = None;
    }
    save_store(dir, &store);
    build_public_state(dir, current_version)
}

pub fn dismiss_version(dir: &Path, current_version: &str, version: &str) -> PublicUpdateState {
    let mut store = load_store(dir);
    store.dismissed_version = version.trim().to_string();
    save_store(dir, &store);
    build_public_state(dir, current_version)
}

pub fn consume_post_update(dir: &Path, current_version: &str) -> PublicUpdateState {
    let mut store = load_store(dir);
    store.pending_post_update = None;
    save_store(dir, &store);
    build_public_state(dir, current_version)
}

// ---------------------------------------------------------------------------
// Release check (HTTPS only, no credentials, generic User-Agent)
// ---------------------------------------------------------------------------

fn api_client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(15))
        .user_agent(USER_AGENT)
        .build()
}

pub async fn check_for_updates(
    dir: &Path,
    current_version: &str,
    manual: bool,
    safe_mode_active: bool,
) -> PublicUpdateState {
    if !manual && safe_mode_active {
        return build_public_state(dir, current_version);
    }

    let store = load_store(dir);
    let now = now_ms();
    if !manual
        && !is_check_due(
            store.last_checked_at_ms,
            store.last_checked_channel,
            store.channel,
            now,
        )
    {
        return build_public_state(dir, current_version);
    }

    let channel = store.channel;
    {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        if rt.checking {
            drop(rt);
            return build_public_state(dir, current_version);
        }
        rt.checking = true;
        if manual {
            rt.manual_result = None;
        }
    }

    let check_result = fetch_releases_and_select(RELEASES_API_URL, channel, current_version).await;

    let mut next_store = load_store(dir);
    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
    rt.checking = false;

    match check_result {
        Ok(best) => {
            let prev_version = next_store.cached_available.as_ref().map(|u| u.version.clone());
            next_store.last_checked_at_ms = now_ms();
            next_store.last_checked_channel = Some(channel);
            let same_version = best.as_ref().map(|u| u.version.clone()) == prev_version;
            if !same_version && rt.download.phase != UpdateDownloadPhase::Downloading {
                rt.download = UpdateProgressSnapshot::default();
            }
            rt.manual_result = if manual {
                Some(if best.is_some() {
                    UpdateManualResult::UpdateFound
                } else {
                    UpdateManualResult::UpToDate
                })
            } else {
                rt.manual_result
            };
            next_store.cached_available = best;
            save_store(dir, &next_store);
        }
        Err(kind) => {
            if manual {
                rt.manual_result = Some(kind);
            }
            // Silent on automatic background check.
        }
    }
    drop(rt);

    build_public_state(dir, current_version)
}

async fn fetch_releases_and_select(
    api_url: &str,
    channel: UpdateChannel,
    current_version: &str,
) -> Result<Option<AvailableUpdate>, UpdateManualResult> {
    let client = api_client().map_err(|_| UpdateManualResult::FailedNetwork)?;
    let resp = client
        .get(api_url)
        .header(ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| UpdateManualResult::FailedNetwork)?;
    let status = resp.status();
    if status == StatusCode::FORBIDDEN || status == StatusCode::TOO_MANY_REQUESTS {
        return Err(UpdateManualResult::FailedRateLimit);
    }
    if !status.is_success() {
        return Err(UpdateManualResult::FailedNetwork);
    }
    let body = resp
        .text()
        .await
        .map_err(|_| UpdateManualResult::FailedNetwork)?;
    Ok(select_available_update(&body, channel, current_version))
}

// ---------------------------------------------------------------------------
// Download with manual redirect allowlist, progress events, cancel & verify
// ---------------------------------------------------------------------------

fn download_client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .https_only(true)
        .redirect(RedirectPolicy::none())
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .user_agent(USER_AGENT)
        .build()
}

fn emit_progress(app: &AppHandle, snap: &UpdateProgressSnapshot) {
    let _ = app.emit(UPDATE_PROGRESS_EVENT, snap);
}

fn set_and_emit_progress(app: &AppHandle, snap: UpdateProgressSnapshot) {
    {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.download = snap.clone();
    }
    emit_progress(app, &snap);
}

fn set_download_error(app: &AppHandle, version: &str, kind: UpdateErrorKind) {
    set_and_emit_progress(
        app,
        UpdateProgressSnapshot {
            phase: UpdateDownloadPhase::Error,
            version: Some(version.to_string()),
            downloaded_bytes: 0,
            total_bytes: 0,
            progress: 0.0,
            installer_path: None,
            error_kind: Some(kind),
        },
    );
}

pub fn cancel_download(dir: &Path, current_version: &str, app: &AppHandle) -> PublicUpdateState {
    let (flag, active_names) = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        let flag = rt.cancel_flag.take();
        let names = rt.active_names.clone();
        rt.download = UpdateProgressSnapshot::default();
        (flag, names)
    };
    if let Some(f) = flag {
        f.store(true, Ordering::SeqCst);
    }
    let udir = updates_dir(dir);
    for name in active_names {
        if name.ends_with(".part") {
            let _ = fs::remove_file(udir.join(name));
        }
    }
    emit_progress(app, &UpdateProgressSnapshot::default());
    build_public_state(dir, current_version)
}

pub fn start_download(dir: PathBuf, current_version: String, app: AppHandle) -> PublicUpdateState {
    let store = load_store(&dir);
    let Some(release) = store
        .cached_available
        .filter(|u| is_newer_version(&u.version, &current_version))
    else {
        return build_public_state(&dir, &current_version);
    };

    if match_setup_asset_name(&release.asset_name).as_deref() != Some(release.version.as_str()) {
        set_download_error(&app, &release.version, UpdateErrorKind::InstallerUnavailable);
        return build_public_state(&dir, &current_version);
    }
    if !is_allowed_update_host(&release.download_url) {
        set_download_error(&app, &release.version, UpdateErrorKind::InvalidHost);
        return build_public_state(&dir, &current_version);
    }

    let part_name = format!("{}.part", release.asset_name);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        if rt.download.phase == UpdateDownloadPhase::Downloading {
            drop(rt);
            return build_public_state(&dir, &current_version);
        }
        rt.cancel_flag = Some(Arc::clone(&cancel_flag));
        rt.active_names.clear();
        rt.active_names.insert(release.asset_name.clone());
        rt.active_names.insert(part_name.clone());
        rt.download = UpdateProgressSnapshot {
            phase: UpdateDownloadPhase::Downloading,
            version: Some(release.version.clone()),
            downloaded_bytes: 0,
            total_bytes: release.asset_size_bytes,
            progress: 0.0,
            installer_path: None,
            error_kind: None,
        };
    }

    let init_snap = runtime()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .download
        .clone();
    emit_progress(&app, &init_snap);

    let dir_for_task = dir.clone();
    tauri::async_runtime::spawn(async move {
        let udir = updates_dir(&dir_for_task);
        let _ = fs::create_dir_all(&udir);
        let final_path = udir.join(&release.asset_name);
        let part_path = udir.join(&part_name);

        // Reuse an already fully downloaded & verified installer on a second press.
        if final_path.is_file() {
            if verify_file_integrity(
                &final_path,
                release.asset_size_bytes,
                release.sha256_digest.as_deref(),
            )
            .is_ok()
            {
                {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    rt.cancel_flag = None;
                    rt.active_names.clear();
                }
                set_and_emit_progress(
                    &app,
                    UpdateProgressSnapshot {
                        phase: UpdateDownloadPhase::Ready,
                        version: Some(release.version.clone()),
                        downloaded_bytes: release.asset_size_bytes,
                        total_bytes: release.asset_size_bytes,
                        progress: 1.0,
                        installer_path: Some(final_path.to_string_lossy().to_string()),
                        error_kind: None,
                    },
                );
                return;
            }
            // Existing file failed verification (verify_file_integrity already deleted it).
        }

        // Resume-safe: always discard any stale `.part` file and restart cleanly.
        if part_path.exists() {
            let _ = fs::remove_file(&part_path);
        }

        let res = download_asset_with_redirects(
            &release,
            &part_path,
            &cancel_flag,
            &app,
        )
        .await;

        let cancelled = cancel_flag.load(Ordering::SeqCst);
        {
            let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
            rt.cancel_flag = None;
            rt.active_names.clear();
        }

        if cancelled {
            let _ = fs::remove_file(&part_path);
            set_and_emit_progress(&app, UpdateProgressSnapshot::default());
            return;
        }

        match res {
            Ok(downloaded_bytes) => {
                if let Err(err_kind) = verify_file_integrity(
                    &part_path,
                    release.asset_size_bytes,
                    release.sha256_digest.as_deref(),
                ) {
                    set_download_error(&app, &release.version, err_kind);
                    return;
                }
                if final_path.exists() {
                    let _ = fs::remove_file(&final_path);
                }
                if fs::rename(&part_path, &final_path).is_err() {
                    let _ = fs::remove_file(&part_path);
                    set_download_error(&app, &release.version, UpdateErrorKind::DownloadFailed);
                    return;
                }
                let final_size = fs::metadata(&final_path)
                    .map(|m| m.len())
                    .unwrap_or(downloaded_bytes);
                set_and_emit_progress(
                    &app,
                    UpdateProgressSnapshot {
                        phase: UpdateDownloadPhase::Ready,
                        version: Some(release.version.clone()),
                        downloaded_bytes: final_size,
                        total_bytes: if release.asset_size_bytes > 0 {
                            release.asset_size_bytes
                        } else {
                            final_size
                        },
                        progress: 1.0,
                        installer_path: Some(final_path.to_string_lossy().to_string()),
                        error_kind: None,
                    },
                );
            }
            Err(err_kind) => {
                let _ = fs::remove_file(&part_path);
                set_download_error(&app, &release.version, err_kind);
            }
        }
    });

    build_public_state(&dir, &current_version)
}

async fn download_asset_with_redirects(
    release: &AvailableUpdate,
    part_path: &Path,
    cancel_flag: &AtomicBool,
    app: &AppHandle,
) -> Result<u64, UpdateErrorKind> {
    let client = download_client().map_err(|_| UpdateErrorKind::DownloadFailed)?;
    let mut url = release.download_url.clone();
    let mut response = None;

    for _hop in 0..=MAX_REDIRECTS {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(UpdateErrorKind::DownloadFailed);
        }
        if !is_allowed_update_host(&url) {
            return Err(UpdateErrorKind::InvalidHost);
        }
        let resp = client
            .get(&url)
            .header(ACCEPT_ENCODING, "identity")
            .send()
            .await
            .map_err(|_| UpdateErrorKind::DownloadFailed)?;
        let status = resp.status();
        if status.is_redirection() {
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(UpdateErrorKind::DownloadFailed)?;
            let base = Url::parse(&url).map_err(|_| UpdateErrorKind::InvalidHost)?;
            let next = base.join(loc).map_err(|_| UpdateErrorKind::InvalidHost)?;
            let next_str = next.to_string();
            if !is_allowed_update_host(&next_str) {
                return Err(UpdateErrorKind::InvalidHost);
            }
            url = next_str;
            continue;
        }
        if !status.is_success() {
            return Err(UpdateErrorKind::DownloadFailed);
        }
        response = Some(resp);
        break;
    }

    let mut resp = response.ok_or(UpdateErrorKind::DownloadFailed)?;
    let total = resp
        .content_length()
        .filter(|&n| n > 0)
        .unwrap_or(release.asset_size_bytes);

    let mut file = File::create(part_path).map_err(|_| UpdateErrorKind::DownloadFailed)?;
    let mut downloaded: u64 = 0;
    let mut last_emit_ms = 0u64;

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(UpdateErrorKind::DownloadFailed);
        }
        let chunk = resp
            .chunk()
            .await
            .map_err(|_| UpdateErrorKind::DownloadFailed)?;
        let Some(bytes) = chunk else {
            break;
        };
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(UpdateErrorKind::DownloadFailed);
        }
        file.write_all(&bytes)
            .map_err(|_| UpdateErrorKind::DownloadFailed)?;
        downloaded = downloaded.saturating_add(bytes.len() as u64);

        let now = now_ms();
        if now.saturating_sub(last_emit_ms) >= DOWNLOAD_PROGRESS_INTERVAL_MS
            || (total > 0 && downloaded >= total)
        {
            last_emit_ms = now;
            let progress = if total > 0 {
                (downloaded as f32 / total as f32).clamp(0.0, 1.0)
            } else {
                0.0
            };
            set_and_emit_progress(
                app,
                UpdateProgressSnapshot {
                    phase: UpdateDownloadPhase::Downloading,
                    version: Some(release.version.clone()),
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    progress,
                    installer_path: None,
                    error_kind: None,
                },
            );
        }
    }

    file.flush().map_err(|_| UpdateErrorKind::DownloadFailed)?;
    Ok(downloaded)
}

// ---------------------------------------------------------------------------
// Detached NSIS installer launch (NEVER silent /S, user consent only)
// ---------------------------------------------------------------------------

pub fn launch_installer_and_exit(
    dir: &Path,
    current_version: &str,
    app: &AppHandle,
) -> Result<(), String> {
    let mut store = load_store(dir);
    let release = store
        .cached_available
        .clone()
        .filter(|u| is_newer_version(&u.version, current_version))
        .ok_or_else(|| "No update available to install".to_string())?;

    if match_setup_asset_name(&release.asset_name).as_deref() != Some(release.version.as_str()) {
        return Err("Installer file name failed validation".to_string());
    }

    let installer_path = updates_dir(dir).join(&release.asset_name);
    if !installer_path.is_file() {
        set_download_error(app, &release.version, UpdateErrorKind::InstallerUnavailable);
        return Err("Downloaded installer is missing".to_string());
    }

    if let Err(err_kind) = verify_file_integrity(
        &installer_path,
        release.asset_size_bytes,
        release.sha256_digest.as_deref(),
    ) {
        set_download_error(app, &release.version, err_kind);
        return Err("Installer verification failed; file removed".to_string());
    }

    // Store target release notes before launching so the new version shows "What's new" once.
    if store.show_whats_new_after_update {
        let entries = if release.newer_releases.is_empty() {
            vec![ReleaseNotesEntry {
                version: release.version.clone(),
                published_date_text: release.published_date_text.clone(),
                release_notes: release.release_notes.clone(),
                is_prerelease: release.is_prerelease,
            }]
        } else {
            release.newer_releases.clone()
        };
        store.pending_post_update = Some(ReleaseNotesPayload {
            version: release.version.clone(),
            entries,
        });
        save_store(dir, &store);
    }

    // Launch NSIS installer detached with NO arguments (never /S, never cmd.exe).
    Command::new(&installer_path)
        .spawn()
        .map_err(|e| format!("Failed to launch installer: {e}"))?;

    app.exit(0);
    Ok(())
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod updater_tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("quern_updater_test_{}_{}", name, now_ms()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        let mut h = Sha256::new();
        h.update(bytes);
        let d = h.finalize();
        let mut s = String::with_capacity(64);
        for b in d {
            use std::fmt::Write as _;
            let _ = write!(&mut s, "{b:02x}");
        }
        s
    }

    #[test]
    fn semver_parsing_and_compare() {
        assert_eq!(
            parse_semver("1.0.0"),
            Some(SemVer {
                major: 1,
                minor: 0,
                patch: 0
            })
        );
        assert_eq!(
            parse_semver("v2.10.3"),
            Some(SemVer {
                major: 2,
                minor: 10,
                patch: 3
            })
        );
        assert_eq!(parse_semver("1.2"), None);
        assert_eq!(parse_semver("1.2.3.4"), None);
        assert_eq!(parse_semver("v1.2.3-beta.1"), None);
        assert!(is_newer_version("1.0.1", "1.0.0"));
        assert!(is_newer_version("1.1.0", "1.0.9"));
        assert!(is_newer_version("2.0.0", "1.9.9"));
        assert!(!is_newer_version("1.0.0", "1.0.0"));
        assert!(!is_newer_version("0.9.9", "1.0.0"));
        assert!(parse_release_tag("v1.2.3").is_some());
        assert!(parse_release_tag("1.2.3").is_none());
        assert!(parse_release_tag("V1.2.3").is_none());
        assert!(parse_release_tag("v1.2.3-rc1").is_none());
    }

    #[test]
    fn asset_name_filter_accepts_only_nsis_setup_exe() {
        assert_eq!(
            match_setup_asset_name("Quern-Windows-v1.2.3-setup.exe"),
            Some("1.2.3".to_string())
        );
        assert_eq!(
            match_setup_asset_name("Quern-Windows-v1.2.3-setup.msi"),
            None
        );
        assert_eq!(
            match_setup_asset_name("Quern-Windows-1.2.3-setup.exe"),
            None
        );
        assert_eq!(
            match_setup_asset_name("Quern-Windows-v1.2.3-setup.exe.sig"),
            None
        );
        assert_eq!(
            match_setup_asset_name("Quern-Windows-v1.2-setup.exe"),
            None
        );
        assert_eq!(
            match_setup_asset_name("Quern-v1.2.3-release.apk"),
            None
        );
    }

    #[test]
    fn redirect_host_allowlist_is_strict() {
        assert!(is_allowed_update_host(
            "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.0.1/Quern-Windows-v1.0.1-setup.exe"
        ));
        assert!(is_allowed_update_host(
            "https://objects.githubusercontent.com/github-production-release-asset/123"
        ));
        assert!(is_allowed_update_host(
            "https://release-assets.githubusercontent.com/foo/bar"
        ));
        assert!(!is_allowed_update_host("http://github.com/a/b"));
        assert!(!is_allowed_update_host("https://evil-github.com/a/b"));
        assert!(!is_allowed_update_host("https://github.com.evil.example/a/b"));
        assert!(!is_allowed_update_host("https://user:pass@github.com/a/b"));
        assert!(!is_allowed_update_host("https://github.com:8443/a/b"));
        assert!(!is_allowed_update_host("https://example.com/setup.exe"));
    }

    #[test]
    fn channel_filtering_handles_prereleases_and_combines_notes() {
        let sample = r#"[
          {
            "tag_name": "v1.0.0",
            "draft": false,
            "prerelease": true,
            "published_at": "2026-12-01T00:00:00Z",
            "body": "Initial prerelease",
            "assets": [{
              "name": "Quern-Windows-v1.0.0-setup.exe",
              "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.0.0/Quern-Windows-v1.0.0-setup.exe",
              "size": 100
            }]
          },
          {
            "tag_name": "v1.1.0",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-10T00:00:00Z",
            "body": "- Stable 1.1",
            "assets": [{
              "name": "Quern-Windows-v1.1.0-setup.exe",
              "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.1.0/Quern-Windows-v1.1.0-setup.exe",
              "size": 200,
              "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            }]
          },
          {
            "tag_name": "v1.2.0",
            "draft": false,
            "prerelease": true,
            "published_at": "2026-12-15T00:00:00Z",
            "body": "- Beta 1.2",
            "assets": [
              {
                "name": "Quern-Windows-v1.2.0-setup.msi",
                "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.2.0/Quern-Windows-v1.2.0-setup.msi",
                "size": 300
              },
              {
                "name": "Quern-Windows-v1.2.0-setup.exe",
                "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.2.0/Quern-Windows-v1.2.0-setup.exe",
                "size": 310
              }
            ]
          },
          {
            "tag_name": "v1.3.0",
            "draft": true,
            "prerelease": false,
            "published_at": "2026-12-20T00:00:00Z",
            "body": "Draft",
            "assets": [{
              "name": "Quern-Windows-v1.3.0-setup.exe",
              "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.3.0/Quern-Windows-v1.3.0-setup.exe",
              "size": 400
            }]
          },
          {
            "tag_name": "v1.4.0",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-21T00:00:00Z",
            "body": "MSI only",
            "assets": [{
              "name": "Quern-Windows-v1.4.0-setup.msi",
              "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.4.0/Quern-Windows-v1.4.0-setup.msi",
              "size": 500
            }]
          }
        ]"#;

        // First run on v1.0.0 with STABLE when only v1.0.0 prerelease exists -> None
        let only_v1 = r#"[{
            "tag_name": "v1.0.0", "draft": false, "prerelease": true,
            "published_at": "2026-12-01T00:00:00Z", "body": "Init",
            "assets": [{"name": "Quern-Windows-v1.0.0-setup.exe", "browser_download_url": "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.0.0/Quern-Windows-v1.0.0-setup.exe", "size": 100}]
        }]"#;
        assert!(select_available_update(only_v1, UpdateChannel::Stable, "1.0.0").is_none());
        assert!(select_available_update(only_v1, UpdateChannel::Beta, "1.0.0").is_none());

        // STABLE picks v1.1.0 (skips v1.2.0 prerelease, v1.3.0 draft, v1.4.0 MSI-only)
        let stable = select_available_update(sample, UpdateChannel::Stable, "1.0.0")
            .expect("stable update");
        assert_eq!(stable.version, "1.1.0");
        assert_eq!(stable.asset_size_bytes, 200);
        assert_eq!(
            stable.sha256_digest.as_deref(),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );
        assert_eq!(stable.newer_releases.len(), 1);

        // BETA picks v1.2.0 (NSIS exe, ignores msi) and combines v1.2.0 + v1.1.0 newest-first
        let beta =
            select_available_update(sample, UpdateChannel::Beta, "1.0.0").expect("beta update");
        assert_eq!(beta.version, "1.2.0");
        assert_eq!(beta.asset_name, "Quern-Windows-v1.2.0-setup.exe");
        assert_eq!(beta.asset_size_bytes, 310);
        let versions: Vec<&str> = beta
            .newer_releases
            .iter()
            .map(|e| e.version.as_str())
            .collect();
        assert_eq!(versions, vec!["1.2.0", "1.1.0"]);
    }

    #[test]
    fn throttle_respects_12h_and_channel_change() {
        let base = 1_700_000_000_000u64;
        assert!(is_check_due(0, None, UpdateChannel::Stable, base));
        assert!(!is_check_due(
            base,
            Some(UpdateChannel::Stable),
            UpdateChannel::Stable,
            base + AUTO_CHECK_INTERVAL_MS - 1
        ));
        assert!(is_check_due(
            base,
            Some(UpdateChannel::Stable),
            UpdateChannel::Stable,
            base + AUTO_CHECK_INTERVAL_MS
        ));
        assert!(is_check_due(
            base,
            Some(UpdateChannel::Stable),
            UpdateChannel::Beta,
            base + 1_000
        ));
    }

    #[test]
    fn verify_integrity_checks_size_and_sha256_and_deletes_on_mismatch() {
        let dir = temp_dir("integrity");
        let payload = b"hello installer bytes";
        let good_hex = sha256_hex(payload);

        let f_ok = dir.join("ok.exe");
        fs::write(&f_ok, payload).unwrap();
        assert!(verify_file_integrity(&f_ok, payload.len() as u64, Some(&good_hex)).is_ok());
        assert!(f_ok.exists());

        let f_size = dir.join("bad_size.exe");
        fs::write(&f_size, payload).unwrap();
        assert_eq!(
            verify_file_integrity(&f_size, payload.len() as u64 + 1, None),
            Err(UpdateErrorKind::SizeMismatch)
        );
        assert!(!f_size.exists());

        let f_hash = dir.join("bad_hash.exe");
        fs::write(&f_hash, payload).unwrap();
        let bad_hex = "0".repeat(64);
        assert_eq!(
            verify_file_integrity(&f_hash, payload.len() as u64, Some(&bad_hex)),
            Err(UpdateErrorKind::DigestMismatch)
        );
        assert!(!f_hash.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn post_update_notes_never_show_on_fresh_install_and_show_once_after_upgrade() {
        let dir = temp_dir("post_update");
        on_app_launch(&dir, "1.0.0");
        assert!(get_public_state(&dir, "1.0.0").pending_post_update.is_none());

        // Simulate saving pending notes before installer launches
        let mut store = load_store(&dir);
        store.pending_post_update = Some(ReleaseNotesPayload {
            version: "1.1.0".to_string(),
            entries: vec![ReleaseNotesEntry {
                version: "1.1.0".to_string(),
                published_date_text: "2026-12-21".to_string(),
                release_notes: "- New feature".to_string(),
                is_prerelease: false,
            }],
        });
        save_store(&dir, &store);

        // Relaunch on new version keeps pending notes
        on_app_launch(&dir, "1.1.0");
        let after = get_public_state(&dir, "1.1.0");
        assert_eq!(
            after.pending_post_update.as_ref().map(|p| p.version.as_str()),
            Some("1.1.0")
        );

        // Consuming clears them permanently
        let consumed = consume_post_update(&dir, "1.1.0");
        assert!(consumed.pending_post_update.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_sha256_digest_accepts_github_format_only() {
        let valid = format!("sha256:{}", "Ab".repeat(32));
        assert_eq!(parse_sha256_digest(&valid), Some("ab".repeat(32)));
        assert_eq!(parse_sha256_digest(&format!("md5:{}", "a".repeat(32))), None);
        assert_eq!(parse_sha256_digest("sha256:1234"), None);
    }
}
