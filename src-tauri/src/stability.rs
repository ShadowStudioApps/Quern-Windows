use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_CRASHES: usize = 5;
const MAX_METRICS: usize = 50;
const CRASH_THRESHOLD: u32 = 2;
const CRASH_WINDOW_MS: u64 = 60_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashRecord {
    pub timestamp_ms: u64,
    pub app_version: String,
    pub thread_name: String,
    pub exception_class: String,
    pub message: String,
    pub stack_trace: String,
    pub in_details: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SafeModeState {
    pub early_crash_count: u32,
    pub last_launch_ms: u64,
    pub last_crash_ms: u64,
    pub safe_mode_active: bool,
    pub home_stable_reached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMetricEvent {
    pub timestamp_ms: u64,
    pub event_type: String,
    pub duration_ms: Option<u64>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CrashRecoverySnapshot {
    pub tab: String,
    pub detail_id: Option<String>,
    pub detail_type: Option<String>,
    pub crashed_in_details: bool,
    pub pending_restore: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn atomic_write_json<T: Serialize>(dir: &PathBuf, name: &str, value: &T) {
    let _ = fs::create_dir_all(dir);
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    if let Ok(json) = serde_json::to_string_pretty(value) {
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

pub fn sanitize_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for token in input.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        let lower = token.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("stremio://")
            || lower.starts_with("quern://")
            || lower.starts_with("ws://")
            || lower.starts_with("wss://")
            || lower.starts_with("magnet:?")
            || lower.starts_with("file://")
        {
            out.push_str("[REDACTED_URL]");
        } else if token.contains('@') && token.contains('.') && !token.starts_with("at") {
            out.push_str("[REDACTED_EMAIL]");
        } else if lower.starts_with("eyj")
            || lower.starts_with("quern1:")
            || lower.starts_with("sb_")
            || lower.starts_with("sk_")
            || lower.starts_with("pk_")
            || lower.starts_with("ghp_")
            || lower.starts_with("rd_")
            || lower.starts_with("ad_")
            || lower.starts_with("tb_")
            || lower.starts_with("pm_")
        {
            out.push_str("[REDACTED_TOKEN]");
        } else if lower.contains("token=")
            || lower.contains("api_key=")
            || lower.contains("apikey=")
            || lower.contains("password=")
            || lower.contains("secret=")
            || lower.contains("authorization=")
        {
            out.push_str("[REDACTED_TOKEN]");
        } else if looks_like_windows_or_unix_path(token) {
            out.push_str("[REDACTED_PATH]");
        } else if looks_like_ipv4(token) {
            out.push_str("[REDACTED_IP]");
        } else {
            out.push_str(token);
        }
    }
    out
}

pub fn sanitize_multiline(input: &str) -> String {
    input
        .lines()
        .take(35)
        .map(sanitize_text)
        .collect::<Vec<_>>()
        .join("\n")
}

fn looks_like_windows_or_unix_path(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/') {
        return true;
    }
    s.starts_with("/Users/") || s.starts_with("/home/") || s.starts_with("/data/")
}

fn looks_like_ipv4(s: &str) -> bool {
    let core = s.split(':').next().unwrap_or(s);
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok())
}

pub fn read_crashes(dir: &PathBuf) -> Vec<CrashRecord> {
    let path = dir.join("crashes.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn record_crash(
    dir: &PathBuf,
    app_version: &str,
    thread_name: &str,
    exception_class: &str,
    message: &str,
    stack_trace: &str,
    in_details: bool,
) -> SafeModeState {
    let now = now_ms();
    let mut crashes = read_crashes(dir);
    crashes.insert(
        0,
        CrashRecord {
            timestamp_ms: now,
            app_version: app_version.to_string(),
            thread_name: sanitize_text(thread_name),
            exception_class: sanitize_text(exception_class),
            message: sanitize_text(message),
            stack_trace: sanitize_multiline(stack_trace),
            in_details,
        },
    );
    crashes.truncate(MAX_CRASHES);
    atomic_write_json(dir, "crashes.json", &crashes);

    // Update Safe Mode state
    let mut sm = read_safe_mode(dir);
    let within_window = sm.last_launch_ms > 0 && now.saturating_sub(sm.last_launch_ms) <= CRASH_WINDOW_MS;
    if !sm.home_stable_reached && within_window {
        sm.early_crash_count = sm.early_crash_count.saturating_add(1);
    } else if !sm.home_stable_reached {
        sm.early_crash_count = 1;
    }
    sm.last_crash_ms = now;
    if sm.early_crash_count >= CRASH_THRESHOLD {
        sm.safe_mode_active = true;
    }
    atomic_write_json(dir, "safe_mode.json", &sm);

    // Mark crash recovery snapshot
    let mut rec = read_crash_recovery(dir);
    rec.crashed_in_details = in_details;
    rec.pending_restore = true;
    atomic_write_json(dir, "crash_recovery.json", &rec);

    sm
}

pub fn read_safe_mode(dir: &PathBuf) -> SafeModeState {
    let path = dir.join("safe_mode.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn on_app_launch(dir: &PathBuf) -> SafeModeState {
    let mut sm = read_safe_mode(dir);
    sm.last_launch_ms = now_ms();
    sm.home_stable_reached = false;
    sm.safe_mode_active = sm.early_crash_count >= CRASH_THRESHOLD;
    atomic_write_json(dir, "safe_mode.json", &sm);
    sm
}

pub fn mark_home_stable(dir: &PathBuf) -> SafeModeState {
    let mut sm = read_safe_mode(dir);
    sm.home_stable_reached = true;
    sm.early_crash_count = 0;
    // Keep safe_mode_active true during this session until user restarts,
    // next launch will be normal because early_crash_count == 0.
    atomic_write_json(dir, "safe_mode.json", &sm);
    sm
}

pub fn prepare_normal_restart(dir: &PathBuf) -> SafeModeState {
    let sm = SafeModeState {
        early_crash_count: 0,
        last_launch_ms: now_ms(),
        last_crash_ms: 0,
        safe_mode_active: false,
        home_stable_reached: true,
    };
    atomic_write_json(dir, "safe_mode.json", &sm);
    sm
}

pub fn read_metrics(dir: &PathBuf) -> Vec<LocalMetricEvent> {
    let path = dir.join("metrics.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn record_metric(dir: &PathBuf, event_type: &str, duration_ms: Option<u64>, detail: &str) {
    let mut events = read_metrics(dir);
    events.insert(
        0,
        LocalMetricEvent {
            timestamp_ms: now_ms(),
            event_type: event_type.to_string(),
            duration_ms,
            detail: sanitize_text(detail),
        },
    );
    events.truncate(MAX_METRICS);
    atomic_write_json(dir, "metrics.json", &events);
}

pub fn read_crash_recovery(dir: &PathBuf) -> CrashRecoverySnapshot {
    let path = dir.join("crash_recovery.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_crash_recovery(dir: &PathBuf, tab: &str, detail_id: Option<String>, detail_type: Option<String>) {
    let mut rec = read_crash_recovery(dir);
    rec.tab = tab.to_string();
    rec.detail_id = detail_id;
    rec.detail_type = detail_type;
    atomic_write_json(dir, "crash_recovery.json", &rec);
}

pub fn consume_crash_recovery(dir: &PathBuf) -> CrashRecoverySnapshot {
    let rec = read_crash_recovery(dir);
    let mut cleared = rec.clone();
    cleared.pending_restore = false;
    cleared.crashed_in_details = false;
    atomic_write_json(dir, "crash_recovery.json", &cleared);
    rec
}

#[allow(clippy::too_many_arguments)]
pub fn build_diagnostic_report(
    dir: &PathBuf,
    app_version: &str,
    theme: &str,
    amoled: bool,
    ui_scale: u32,
    addons_count: usize,
    plugins_count: usize,
    collections_count: usize,
    profiles_count: usize,
    signed_in: bool,
    last_sync_at: u64,
    nav_style: &str,
) -> String {
    let sm = read_safe_mode(dir);
    let crashes = read_crashes(dir);
    let metrics = read_metrics(dir);

    let starts = metrics.iter().filter(|m| m.event_type == "PLAYBACK_START").count();
    let failures = metrics.iter().filter(|m| m.event_type == "PLAYBACK_FAILURE").count();
    let switches = metrics.iter().filter(|m| m.event_type == "SOURCE_SWITCH").count();
    let fail_rate = if starts > 0 {
        format!("{:.1}% ({failures}/{starts})", (failures as f64 / starts as f64) * 100.0)
    } else {
        "N/A".to_string()
    };

    let theme_line = if sm.safe_mode_active {
        format!("SAFE_MODE_DEFAULT (saved: {theme})")
    } else {
        theme.to_string()
    };

    let mut lines = vec![
        format!("Quern Windows Diagnostic Report"),
        format!("Generated (epoch ms): {}", now_ms()),
        String::new(),
        "[App & Device]".to_string(),
        format!("App version: {app_version}"),
        format!("Platform: {} ({})", std::env::consts::OS, std::env::consts::ARCH),
        format!("Navigation style: {nav_style}"),
        format!("Safe Mode: {}", if sm.safe_mode_active { "ACTIVE" } else { "off" }),
        String::new(),
        "[Appearance]".to_string(),
        format!("Theme: {theme_line}"),
        format!("AMOLED pure black: {}", if amoled && !sm.safe_mode_active { "on" } else { "off" }),
        format!("Interface size: {ui_scale}%"),
        String::new(),
        "[Counts & Storage]".to_string(),
        format!("Addons: {addons_count}"),
        format!("Plugins: {plugins_count}"),
        format!("Collections: {collections_count}"),
        format!("Profiles: {profiles_count}"),
        "State schema: v2 (v1.12.0 parity)".to_string(),
        String::new(),
        "[Sync]".to_string(),
        format!("Account signed in: {}", if signed_in { "yes" } else { "no" }),
        format!("Last synced (epoch ms): {last_sync_at}"),
        String::new(),
        "[Local Metrics]".to_string(),
        format!("Playback starts: {starts}"),
        format!("Playback failures: {failures}"),
        format!("Playback failure rate: {fail_rate}"),
        format!("Source switches: {switches}"),
    ];

    if !metrics.is_empty() {
        lines.push("Recent events:".to_string());
        for ev in metrics.iter().take(20) {
            let dur = ev.duration_ms.map(|d| format!(" ({d}ms)")).unwrap_or_default();
            lines.push(format!("  - [{}] {}{}: {}", ev.timestamp_ms, ev.event_type, dur, ev.detail));
        }
    }

    lines.push(String::new());
    lines.push(format!("[Recent Crashes (last {})]", crashes.len()));
    if crashes.is_empty() {
        lines.push("None recorded.".to_string());
    } else {
        for c in &crashes {
            lines.push(format!(
                "--- [{}] v{} thread={} inDetails={} ---",
                c.timestamp_ms, c.app_version, c.thread_name, c.in_details
            ));
            lines.push(format!("{}: {}", c.exception_class, c.message));
            if !c.stack_trace.is_empty() {
                lines.push(c.stack_trace.clone());
            }
        }
    }

    lines
        .iter()
        .map(|l| sanitize_text(l))
        .collect::<Vec<_>>()
        .join("\n")
}
