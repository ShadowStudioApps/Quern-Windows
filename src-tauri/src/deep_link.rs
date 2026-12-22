use crate::addons::{parse_manifest_json, InstalledAddon};
use crate::plugins::{fetch_public_https, parse_public_https_url, MAX_MANIFEST_BYTES};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

#[cfg(windows)]
use tauri::Emitter;

pub const DEEP_LINK_EVENT: &str = "deep-link://received";
pub const MAX_DEEP_LINK_LEN: usize = 2048;

const SETTINGS_FILE_NAME: &str = "desktop_links.json";
const QUERN_PROTOCOL_SUBKEY: &str = r"Software\Classes\quern";
const STREMIO_PROTOCOL_SUBKEY: &str = r"Software\Classes\stremio";
const STREMIO_BACKUP_SUBKEY: &str = r"Software\Quern\StremioBackup";
const QUERN_SOFTWARE_SUBKEY: &str = r"Software\Quern";

#[cfg(windows)]
const SINGLE_INSTANCE_MUTEX_NAME: &str = r"Local\QuernWindowsSingleInstanceMutex";
#[cfg(windows)]
const IPC_WINDOW_CLASS: &str = "QuernWindowsSingleInstanceWnd";
#[cfg(windows)]
const COPYDATA_LINK: usize = 1;
#[cfg(windows)]
const COPYDATA_FOCUS: usize = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DeepLinkAction {
    #[serde(rename_all = "camelCase")]
    AddonManifest { manifest_url: String, host: String },
    #[serde(rename_all = "camelCase")]
    Ignored { reason: String },
    #[serde(rename_all = "camelCase")]
    Rejected { reason: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonLinkPreview {
    pub manifest_url: String,
    pub host: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub logo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LinkSettings {
    #[serde(default)]
    pub stremio_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicLinkSettings {
    pub stremio_enabled: bool,
    pub stremio_registered_to_quern: bool,
    pub quern_registered: bool,
    pub needs_confirm: bool,
    pub existing_handler: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StremioEnableDecision {
    AlreadyOwned,
    NeedsConfirm { existing_handler: String },
    Register { save_backup: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StremioDisableDecision {
    LeaveAlone,
    RestorePrevious,
    DeleteKeys,
}

static PENDING_LINKS: OnceLock<Mutex<Vec<DeepLinkAction>>> = OnceLock::new();

fn pending_links() -> &'static Mutex<Vec<DeepLinkAction>> {
    PENDING_LINKS.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn push_pending_link(action: DeepLinkAction) {
    let mut guard = pending_links().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() < 16 {
        guard.push(action);
    }
}

pub fn drain_pending_links() -> Vec<DeepLinkAction> {
    let mut guard = pending_links().lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}

fn settings_path(dir: &Path) -> PathBuf {
    dir.join(SETTINGS_FILE_NAME)
}

pub fn load_settings(dir: &Path) -> LinkSettings {
    fs::read_to_string(settings_path(dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_settings(dir: &Path, settings: &LinkSettings) {
    let _ = fs::create_dir_all(dir);
    let path = settings_path(dir);
    let tmp = dir.join(format!("{SETTINGS_FILE_NAME}.tmp"));
    if let Ok(raw) = serde_json::to_string_pretty(settings) {
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

// ---------------------------------------------------------------------------
// Pure URL parser & validation (addon manifest links ONLY)
// ---------------------------------------------------------------------------

pub fn extract_deep_link_arg(args: &[String]) -> Option<String> {
    args.iter().skip(1).find_map(|a| {
        let t = a.trim().trim_matches('"');
        let lower = t.to_ascii_lowercase();
        if lower.starts_with("quern://") || lower.starts_with("stremio://") {
            Some(t.to_string())
        } else {
            None
        }
    })
}

/// Validates and normalizes an incoming browser link (`quern://` or `stremio://`).
/// Accepts **addon manifest links only**, converting `stremio://` / `quern://` to `https://`
/// and running full public HTTPS validation via `plugins::parse_public_https_url`.
/// Ignores `QUERN1:` codes and `quern://link` with a neutral message.
/// Never includes the full URL inside error messages (may contain personal keys).
pub fn parse_incoming_deep_link(raw: &str) -> DeepLinkAction {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return DeepLinkAction::Rejected {
            reason: "empty_link".to_string(),
        };
    }
    if trimmed.len() > MAX_DEEP_LINK_LEN {
        return DeepLinkAction::Rejected {
            reason: "link_too_long".to_string(),
        };
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return DeepLinkAction::Rejected {
            reason: "invalid_link".to_string(),
        };
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("quern1:") {
        return DeepLinkAction::Ignored {
            reason: "unsupported_link".to_string(),
        };
    }

    let candidate_https: String = if lower.starts_with("stremio://") {
        let rest = &trimmed["stremio://".len()..];
        format!("https://{rest}")
    } else if lower.starts_with("quern://") {
        let rest = &trimmed["quern://".len()..];
        let rest_lower = rest.to_ascii_lowercase();
        if rest_lower == "link"
            || rest_lower.starts_with("link/")
            || rest_lower.starts_with("link?")
            || rest_lower.starts_with("link#")
        {
            return DeepLinkAction::Ignored {
                reason: "unsupported_link".to_string(),
            };
        }

        // Check `quern://install?url=<encoded>` or `quern://addon?url=<encoded>`
        if rest_lower.starts_with("install?") || rest_lower.starts_with("addon?") {
            let synthetic = format!("https://quern.local/{rest}");
            let Ok(parsed_q) = Url::parse(&synthetic) else {
                return DeepLinkAction::Rejected {
                    reason: "invalid_link".to_string(),
                };
            };
            let Some((_, raw_target)) = parsed_q.query_pairs().find(|(k, _)| k == "url") else {
                return DeepLinkAction::Ignored {
                    reason: "unsupported_link".to_string(),
                };
            };
            let t = raw_target.trim();
            if t.len() > MAX_DEEP_LINK_LEN || t.chars().any(|c| c.is_control()) {
                return DeepLinkAction::Rejected {
                    reason: "invalid_link".to_string(),
                };
            }
            let t_lower = t.to_ascii_lowercase();
            if t_lower.contains("quern1:") {
                return DeepLinkAction::Ignored {
                    reason: "unsupported_link".to_string(),
                };
            }
            if t_lower.starts_with("stremio://") {
                format!("https://{}", &t["stremio://".len()..])
            } else {
                t.to_string()
            }
        } else {
            format!("https://{rest}")
        }
    } else {
        return DeepLinkAction::Rejected {
            reason: "unsupported_scheme".to_string(),
        };
    };

    if candidate_https.len() > MAX_DEEP_LINK_LEN {
        return DeepLinkAction::Rejected {
            reason: "link_too_long".to_string(),
        };
    }

    let (parsed, host, _port) = match parse_public_https_url(&candidate_https) {
        Ok(v) => v,
        Err(_) => {
            return DeepLinkAction::Rejected {
                reason: "invalid_or_private_host".to_string(),
            };
        }
    };

    let path_lower = parsed.path().to_ascii_lowercase();
    if !path_lower.ends_with("/manifest.json") {
        return DeepLinkAction::Ignored {
            reason: "unsupported_link".to_string(),
        };
    }

    DeepLinkAction::AddonManifest {
        manifest_url: parsed.to_string(),
        host,
    }
}

// ---------------------------------------------------------------------------
// Safe manifest preview & install (uses plugins::fetch_public_https)
// ---------------------------------------------------------------------------

/// Validates an already-normalized HTTPS addon manifest URL (from a parsed deep link
/// or user confirmation dialog), returning `(normalized_url, host)`.
pub fn validate_https_manifest_url(raw_url: &str) -> Result<(String, String), String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Link is empty".to_string());
    }
    if trimmed.len() > MAX_DEEP_LINK_LEN {
        return Err("Link exceeds maximum length".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Link contains invalid control characters".to_string());
    }
    let (parsed, host, _port) = parse_public_https_url(trimmed)?;
    if !parsed.path().to_ascii_lowercase().ends_with("/manifest.json") {
        return Err("Link must point to a manifest.json file".to_string());
    }
    Ok((parsed.to_string(), host))
}

pub async fn preview_addon_manifest_from_link(raw_url: &str) -> Result<AddonLinkPreview, String> {
    let (manifest_url, host) = validate_https_manifest_url(raw_url)?;
    let addon = fetch_addon_via_public_https(&manifest_url).await?;
    Ok(AddonLinkPreview {
        manifest_url: addon.manifest_url,
        host,
        id: addon.id,
        name: addon.name,
        version: addon.version,
        description: addon.description,
        logo: addon.logo,
    })
}

pub async fn fetch_addon_via_public_https(manifest_url: &str) -> Result<InstalledAddon, String> {
    let (clean_url, _host) = validate_https_manifest_url(manifest_url)?;
    let empty_headers = HashMap::new();
    let res = fetch_public_https(
        &clean_url,
        "GET",
        &empty_headers,
        None,
        None,
        Duration::from_secs(10),
        MAX_MANIFEST_BYTES,
        "Addon manifest",
    )
    .await?;
    if !res.ok {
        return Err(format!("Addon returned HTTP {}", res.status));
    }
    let root: Value =
        serde_json::from_slice(&res.body).map_err(|_| "Invalid addon manifest JSON".to_string())?;
    let base_url = clean_url
        .split('?')
        .next()
        .unwrap_or(&clean_url)
        .trim_end_matches("/manifest.json")
        .trim_end_matches('/')
        .to_string();
    parse_manifest_json(clean_url, base_url, &root)
}

// ---------------------------------------------------------------------------
// Pure protocol registry decisions (unit-tested)
// ---------------------------------------------------------------------------

pub fn build_protocol_command(exe_path: &str) -> String {
    let clean = exe_path.trim().trim_matches('"');
    format!("\"{clean}\" \"%1\"")
}

pub fn command_belongs_to_quern(existing_cmd: &str, current_exe: &str) -> bool {
    let lower_cmd = existing_cmd.trim().to_ascii_lowercase();
    if lower_cmd.is_empty() {
        return false;
    }
    let lower_exe = current_exe.trim().trim_matches('"').to_ascii_lowercase();
    if !lower_exe.is_empty() && lower_cmd.contains(&lower_exe) {
        return true;
    }
    lower_cmd.contains("quern-windows.exe")
}

pub fn decide_stremio_enable(
    existing_cmd: Option<&str>,
    current_exe: &str,
    confirmed_replace: bool,
) -> StremioEnableDecision {
    match existing_cmd.map(str::trim).filter(|s| !s.is_empty()) {
        None => StremioEnableDecision::Register { save_backup: false },
        Some(cmd) if command_belongs_to_quern(cmd, current_exe) => {
            StremioEnableDecision::AlreadyOwned
        }
        Some(cmd) if !confirmed_replace => StremioEnableDecision::NeedsConfirm {
            existing_handler: cmd.to_string(),
        },
        Some(_) => StremioEnableDecision::Register { save_backup: true },
    }
}

pub fn decide_stremio_disable(
    existing_cmd: Option<&str>,
    current_exe: &str,
    has_backup: bool,
) -> StremioDisableDecision {
    match existing_cmd.map(str::trim).filter(|s| !s.is_empty()) {
        Some(cmd) if !command_belongs_to_quern(cmd, current_exe) => {
            StremioDisableDecision::LeaveAlone
        }
        _ if has_backup => StremioDisableDecision::RestorePrevious,
        _ => StremioDisableDecision::DeleteKeys,
    }
}

pub fn decide_protocol_self_heal(
    enabled: bool,
    safe_mode_active: bool,
    is_debug_build: bool,
    existing_cmd: Option<&str>,
    current_exe: &str,
    allow_overwrite_other: bool,
) -> bool {
    if !enabled || safe_mode_active || is_debug_build {
        return false;
    }
    let clean_exe = current_exe.trim().trim_matches('"');
    if clean_exe.is_empty() {
        return false;
    }
    let expected = build_protocol_command(clean_exe);
    match existing_cmd.map(str::trim).filter(|s| !s.is_empty()) {
        None => true,
        Some(existing) if existing.eq_ignore_ascii_case(&expected) => false,
        Some(existing) => allow_overwrite_other || command_belongs_to_quern(existing, clean_exe),
    }
}

// ---------------------------------------------------------------------------
// HKCU\Software\Classes\<scheme> registry operations
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn read_hk_string(
    root: windows_sys::Win32::System::Registry::HKEY,
    subkey: &str,
    value_name: Option<&str>,
) -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, KEY_QUERY_VALUE, REG_EXPAND_SZ, REG_SZ,
    };
    let sk = to_wide(subkey);
    let mut hkey: HKEY = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(root, sk.as_ptr(), 0, KEY_QUERY_VALUE, &mut hkey) } != 0 {
        return None;
    }
    let vn_wide = value_name.map(to_wide);
    let vn_ptr = vn_wide
        .as_ref()
        .map(|w| w.as_ptr())
        .unwrap_or(std::ptr::null());
    let mut vtype: u32 = 0;
    let mut data_len: u32 = 0;
    let s1 = unsafe {
        RegQueryValueExW(
            hkey,
            vn_ptr,
            std::ptr::null_mut(),
            &mut vtype,
            std::ptr::null_mut(),
            &mut data_len,
        )
    };
    if s1 != 0 || (vtype != REG_SZ && vtype != REG_EXPAND_SZ) {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        return None;
    }
    if data_len == 0 {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        return Some(String::new());
    }
    let mut buf = vec![0u16; (data_len as usize).div_ceil(2)];
    let s2 = unsafe {
        RegQueryValueExW(
            hkey,
            vn_ptr,
            std::ptr::null_mut(),
            &mut vtype,
            buf.as_mut_ptr() as *mut u8,
            &mut data_len,
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if s2 != 0 {
        return None;
    }
    let u16_len = (data_len as usize) / 2;
    let slice = &buf[..u16_len.min(buf.len())];
    let nul = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    Some(String::from_utf16_lossy(&slice[..nul]))
}

#[cfg(windows)]
fn read_hkcu_string(subkey: &str, value_name: Option<&str>) -> Option<String> {
    read_hk_string(
        windows_sys::Win32::System::Registry::HKEY_CURRENT_USER,
        subkey,
        value_name,
    )
}

#[cfg(windows)]
fn read_hkcr_string(subkey: &str, value_name: Option<&str>) -> Option<String> {
    read_hk_string(
        windows_sys::Win32::System::Registry::HKEY_CLASSES_ROOT,
        subkey,
        value_name,
    )
}

#[cfg(windows)]
fn write_hkcu_string(subkey: &str, value_name: Option<&str>, value: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    let sk = to_wide(subkey);
    let mut hkey: HKEY = std::ptr::null_mut();
    let mut disp: u32 = 0;
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            sk.as_ptr(),
            0,
            std::ptr::null_mut(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            std::ptr::null(),
            &mut hkey,
            &mut disp,
        )
    };
    if status != 0 {
        return Err(format!("Failed creating registry key (code {status})"));
    }
    let vn_wide = value_name.map(to_wide);
    let vn_ptr = vn_wide
        .as_ref()
        .map(|w| w.as_ptr())
        .unwrap_or(std::ptr::null());
    let data = to_wide(value);
    let byte_len = (data.len() * 2) as u32;
    let set_status =
        unsafe { RegSetValueExW(hkey, vn_ptr, 0, REG_SZ, data.as_ptr() as *const u8, byte_len) };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if set_status == 0 {
        Ok(())
    } else {
        Err(format!("Failed writing registry value (code {set_status})"))
    }
}

#[cfg(windows)]
fn delete_hkcu_key_if_exists(subkey: &str) {
    use windows_sys::Win32::System::Registry::{RegDeleteKeyW, HKEY_CURRENT_USER};
    let sk = to_wide(subkey);
    unsafe {
        let _ = RegDeleteKeyW(HKEY_CURRENT_USER, sk.as_ptr());
    }
}

#[cfg(windows)]
fn write_protocol_handler(scheme_subkey: &str, label: &str, exe_path: &str) -> Result<(), String> {
    let cmd = build_protocol_command(exe_path);
    write_hkcu_string(scheme_subkey, None, label)?;
    write_hkcu_string(scheme_subkey, Some("URL Protocol"), "")?;
    write_hkcu_string(&format!(r"{scheme_subkey}\shell\open\command"), None, &cmd)?;
    Ok(())
}

#[cfg(windows)]
fn delete_protocol_handler_tree(scheme_subkey: &str) {
    delete_hkcu_key_if_exists(&format!(r"{scheme_subkey}\shell\open\command"));
    delete_hkcu_key_if_exists(&format!(r"{scheme_subkey}\shell\open"));
    delete_hkcu_key_if_exists(&format!(r"{scheme_subkey}\shell"));
    delete_hkcu_key_if_exists(scheme_subkey);
}

#[cfg(windows)]
fn read_protocol_command(scheme_subkey: &str) -> Option<String> {
    read_hkcu_string(&format!(r"{scheme_subkey}\shell\open\command"), None)
}

#[cfg(not(windows))]
fn read_protocol_command(_scheme_subkey: &str) -> Option<String> {
    None
}

#[cfg(not(windows))]
fn read_hkcu_string(_subkey: &str, _value_name: Option<&str>) -> Option<String> {
    None
}

#[cfg(not(windows))]
fn write_protocol_handler(
    _scheme_subkey: &str,
    _label: &str,
    _exe_path: &str,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
fn delete_protocol_handler_tree(_scheme_subkey: &str) {}

#[cfg(not(windows))]
fn write_hkcu_string(_subkey: &str, _value_name: Option<&str>, _value: &str) -> Result<(), String> {
    Ok(())
}

pub fn current_exe_str() -> String {
    std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn get_public_link_settings(dir: &Path) -> PublicLinkSettings {
    let s = load_settings(dir);
    let exe = current_exe_str();
    let quern_cmd = read_protocol_command(QUERN_PROTOCOL_SUBKEY);
    let stremio_cmd = read_protocol_command(STREMIO_PROTOCOL_SUBKEY);
    let quern_registered = quern_cmd
        .as_deref()
        .map(|c| command_belongs_to_quern(c, &exe))
        .unwrap_or(false);
    let stremio_registered_to_quern = stremio_cmd
        .as_deref()
        .map(|c| command_belongs_to_quern(c, &exe))
        .unwrap_or(false);
    PublicLinkSettings {
        stremio_enabled: s.stremio_enabled,
        stremio_registered_to_quern,
        quern_registered,
        needs_confirm: false,
        existing_handler: None,
    }
}

#[cfg(windows)]
fn delete_stremio_backup_keys() {
    delete_hkcu_key_if_exists(STREMIO_BACKUP_SUBKEY);
    delete_hkcu_key_if_exists(QUERN_SOFTWARE_SUBKEY);
}

#[cfg(windows)]
fn read_stremio_command_hkcr() -> Option<String> {
    read_hkcr_string(r"stremio\shell\open\command", None)
}

#[cfg(not(windows))]
fn read_stremio_command_hkcr() -> Option<String> {
    None
}

#[cfg(not(windows))]
fn delete_stremio_backup_keys() {}

#[cfg(not(windows))]
fn delete_hkcu_key_if_exists(_subkey: &str) {}

pub fn set_stremio_handler(
    dir: &Path,
    enabled: bool,
    confirmed_replace: bool,
    safe_mode_active: bool,
) -> Result<PublicLinkSettings, String> {
    if safe_mode_active {
        return Err("Protocol registration cannot be changed while in Safe Mode.".to_string());
    }
    let exe = current_exe_str();
    if exe.is_empty() {
        return Err("Failed resolving executable path".to_string());
    }
    let mut settings = load_settings(dir);
    // Detection uses merged HKEY_CLASSES_ROOT so HKLM handlers also require confirmation.
    let hkcr_cmd = read_stremio_command_hkcr();
    // Backup, write, restore, and delete operate strictly on HKCU only.
    let hkcu_cmd = read_protocol_command(STREMIO_PROTOCOL_SUBKEY);

    if enabled {
        match decide_stremio_enable(hkcr_cmd.as_deref(), &exe, confirmed_replace) {
            StremioEnableDecision::AlreadyOwned => {
                settings.stremio_enabled = true;
                save_settings(dir, &settings);
                Ok(get_public_link_settings(dir))
            }
            StremioEnableDecision::NeedsConfirm { existing_handler } => {
                let mut pub_s = get_public_link_settings(dir);
                pub_s.needs_confirm = true;
                pub_s.existing_handler = Some(existing_handler);
                Ok(pub_s)
            }
            StremioEnableDecision::Register { save_backup: _ } => {
                // Only back up an existing HKCU entry (if the previous handler was HKLM-only,
                // deleting Quern's HKCU key on disable/uninstall naturally restores HKLM).
                if let Some(ref prev_hkcu_cmd) = hkcu_cmd {
                    if !prev_hkcu_cmd.trim().is_empty()
                        && !command_belongs_to_quern(prev_hkcu_cmd, &exe)
                    {
                        let prev_root = read_hkcu_string(STREMIO_PROTOCOL_SUBKEY, None)
                            .unwrap_or_else(|| "URL:Stremio Protocol".to_string());
                        let had_url_proto =
                            read_hkcu_string(STREMIO_PROTOCOL_SUBKEY, Some("URL Protocol"))
                                .is_some();
                        let _ = write_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Existed"), "1");
                        let _ =
                            write_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Command"), prev_hkcu_cmd);
                        let _ = write_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Root"), &prev_root);
                        let _ = write_hkcu_string(
                            STREMIO_BACKUP_SUBKEY,
                            Some("HadUrlProtocol"),
                            if had_url_proto { "1" } else { "0" },
                        );
                    }
                }
                write_protocol_handler(STREMIO_PROTOCOL_SUBKEY, "URL:Stremio Protocol", &exe)?;
                settings.stremio_enabled = true;
                save_settings(dir, &settings);
                Ok(get_public_link_settings(dir))
            }
        }
    } else {
        let backup_existed = read_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Existed"))
            .map(|v| v == "1")
            .unwrap_or(false);
        let backup_cmd = read_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Command"))
            .filter(|v| !v.trim().is_empty());
        let has_backup = backup_existed && backup_cmd.is_some();

        match decide_stremio_disable(hkcu_cmd.as_deref(), &exe, has_backup) {
            StremioDisableDecision::LeaveAlone => {
                // Another app owns HKCU stremio:// now — leave its keys untouched.
            }
            StremioDisableDecision::RestorePrevious => {
                if let Some(ref prev_cmd) = backup_cmd {
                    let prev_root = read_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("Root"))
                        .unwrap_or_else(|| "URL:Stremio Protocol".to_string());
                    let had_url_proto =
                        read_hkcu_string(STREMIO_BACKUP_SUBKEY, Some("HadUrlProtocol"))
                            .map(|v| v == "1")
                            .unwrap_or(true);
                    let _ = write_hkcu_string(STREMIO_PROTOCOL_SUBKEY, None, &prev_root);
                    if had_url_proto {
                        let _ =
                            write_hkcu_string(STREMIO_PROTOCOL_SUBKEY, Some("URL Protocol"), "");
                    } else {
                        use windows_sys::Win32::System::Registry::{
                            RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
                            KEY_SET_VALUE,
                        };
                        let sk = to_wide(STREMIO_PROTOCOL_SUBKEY);
                        let vn = to_wide("URL Protocol");
                        let mut hkey: HKEY = std::ptr::null_mut();
                        if unsafe {
                            RegOpenKeyExW(
                                HKEY_CURRENT_USER,
                                sk.as_ptr(),
                                0,
                                KEY_SET_VALUE,
                                &mut hkey,
                            )
                        } == 0
                        {
                            unsafe {
                                let _ = RegDeleteValueW(hkey, vn.as_ptr());
                                let _ = RegCloseKey(hkey);
                            }
                        }
                    }
                    let _ = write_hkcu_string(
                        &format!(r"{STREMIO_PROTOCOL_SUBKEY}\shell\open\command"),
                        None,
                        prev_cmd,
                    );
                }
            }
            StremioDisableDecision::DeleteKeys => {
                delete_protocol_handler_tree(STREMIO_PROTOCOL_SUBKEY);
            }
        }
        delete_stremio_backup_keys();
        settings.stremio_enabled = false;
        save_settings(dir, &settings);
        Ok(get_public_link_settings(dir))
    }
}

/// Automatically registers/self-heals `quern://`, and self-heals `stremio://` ONLY
/// when the user opted in and no other app took ownership of `stremio://`.
/// Skipped in dev builds (`debug_assertions`) and Safe Mode.
pub fn self_heal_protocols_on_startup(dir: &Path, safe_mode_active: bool) {
    if cfg!(debug_assertions) || safe_mode_active {
        return;
    }
    let exe = current_exe_str();
    if exe.is_empty() {
        return;
    }
    let quern_cmd = read_protocol_command(QUERN_PROTOCOL_SUBKEY);
    if decide_protocol_self_heal(
        true,
        safe_mode_active,
        cfg!(debug_assertions),
        quern_cmd.as_deref(),
        &exe,
        true,
    ) {
        let _ = write_protocol_handler(QUERN_PROTOCOL_SUBKEY, "URL:Quern Protocol", &exe);
    }

    let settings = load_settings(dir);
    if settings.stremio_enabled {
        let stremio_cmd = read_protocol_command(STREMIO_PROTOCOL_SUBKEY);
        if decide_protocol_self_heal(
            true,
            safe_mode_active,
            cfg!(debug_assertions),
            stremio_cmd.as_deref(),
            &exe,
            false,
        ) {
            let _ = write_protocol_handler(STREMIO_PROTOCOL_SUBKEY, "URL:Stremio Protocol", &exe);
        }
    }
}

// ---------------------------------------------------------------------------
// Single-instance named mutex + WM_COPYDATA IPC listener (Windows)
// ---------------------------------------------------------------------------

#[cfg(windows)]
static SINGLE_INSTANCE_HANDLE: OnceLock<isize> = OnceLock::new();
#[cfg(windows)]
static IPC_APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();

#[cfg(windows)]
pub fn acquire_single_instance_or_forward(args: &[String]) -> bool {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name = to_wide(SINGLE_INSTANCE_MUTEX_NAME);
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return true;
    }
    let err = unsafe { GetLastError() };
    if err == ERROR_ALREADY_EXISTS {
        forward_to_existing_instance(args);
        return false;
    }
    let _ = SINGLE_INSTANCE_HANDLE.set(handle as isize);
    true
}

#[cfg(not(windows))]
pub fn acquire_single_instance_or_forward(_args: &[String]) -> bool {
    true
}

#[cfg(windows)]
#[repr(C)]
struct CopyDataStruct {
    dw_data: usize,
    cb_data: u32,
    lp_data: *mut core::ffi::c_void,
}

#[cfg(windows)]
fn forward_to_existing_instance(args: &[String]) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, FindWindowExW, GetWindowThreadProcessId, SendMessageTimeoutW,
        HWND_MESSAGE, SMTO_ABORTIFHUNG, WM_COPYDATA,
    };

    let link_opt = extract_deep_link_arg(args);
    let start_min = crate::tray::args_include_start_minimized(args);
    if link_opt.is_none() && start_min {
        // Second `--start-minimized` launch with no link must NOT pop the window up.
        return;
    }

    let class_w = to_wide(IPC_WINDOW_CLASS);
    let mut hwnd = std::ptr::null_mut();
    // Wait up to ~5s (50 x 100ms) in case the first instance is still starting up.
    for _ in 0..50 {
        hwnd = unsafe {
            FindWindowExW(
                HWND_MESSAGE,
                std::ptr::null_mut(),
                class_w.as_ptr(),
                std::ptr::null(),
            )
        };
        if !hwnd.is_null() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if hwnd.is_null() {
        return;
    }

    // Grant the existing instance permission to bring its window to the foreground.
    let mut pid: u32 = 0;
    unsafe {
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != 0 {
            let _ = AllowSetForegroundWindow(pid);
        }
    }

    let (dw_data, payload_bytes): (usize, Vec<u8>) = match link_opt {
        Some(link) => (COPYDATA_LINK, link.into_bytes()),
        None => (COPYDATA_FOCUS, Vec::new()),
    };

    let mut cds = CopyDataStruct {
        dw_data,
        cb_data: payload_bytes.len().min(MAX_DEEP_LINK_LEN) as u32,
        lp_data: if payload_bytes.is_empty() {
            std::ptr::null_mut()
        } else {
            payload_bytes.as_ptr() as *mut _
        },
    };
    let mut result: usize = 0;
    unsafe {
        let _ = SendMessageTimeoutW(
            hwnd,
            WM_COPYDATA,
            0,
            &mut cds as *mut CopyDataStruct as isize,
            SMTO_ABORTIFHUNG,
            2000,
            &mut result,
        );
    }
}

#[cfg(windows)]
unsafe extern "system" fn ipc_wnd_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, PostQuitMessage, WM_COPYDATA, WM_DESTROY,
    };

    if msg == WM_COPYDATA {
        let cds_ptr = lparam as *const CopyDataStruct;
        if !cds_ptr.is_null() {
            let cds = &*cds_ptr;
            let app_opt = IPC_APP_HANDLE
                .get()
                .and_then(|m| m.lock().ok())
                .and_then(|g| g.clone());
            if let Some(app) = app_opt {
                if cds.dw_data == COPYDATA_FOCUS {
                    crate::tray::restore_main_window(&app);
                } else if cds.dw_data == COPYDATA_LINK && !cds.lp_data.is_null() && cds.cb_data > 0 {
                    let len = (cds.cb_data as usize).min(MAX_DEEP_LINK_LEN + 1);
                    let slice = std::slice::from_raw_parts(cds.lp_data as *const u8, len);
                    let raw = String::from_utf8_lossy(slice).to_string();
                    crate::tray::restore_main_window(&app);
                    let action = parse_incoming_deep_link(&raw);
                    push_pending_link(action);
                    // Bare signal event: frontend drains PENDING_LINKS to avoid duplicate delivery.
                    let _ = app.emit(DEEP_LINK_EVENT, ());
                }
            }
        }
        return 1;
    }
    if msg == WM_DESTROY {
        PostQuitMessage(0);
        return 0;
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

#[cfg(windows)]
pub fn start_ipc_listener(app: AppHandle) {
    let slot = IPC_APP_HANDLE.get_or_init(|| Mutex::new(None));
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(app);

    let _ = std::thread::Builder::new()
        .name("quern-single-instance".to_string())
        .spawn(|| {
            use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DispatchMessageW, GetMessageW, RegisterClassW, TranslateMessage,
                HWND_MESSAGE, MSG, WNDCLASSW,
            };

            let class_w = to_wide(IPC_WINDOW_CLASS);
            let hinst = unsafe { GetModuleHandleW(std::ptr::null()) };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(ipc_wnd_proc),
                hInstance: hinst,
                lpszClassName: class_w.as_ptr(),
                ..unsafe { std::mem::zeroed() }
            };
            unsafe {
                let _ = RegisterClassW(&wc);
                let hwnd = CreateWindowExW(
                    0,
                    class_w.as_ptr(),
                    std::ptr::null(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    hinst,
                    std::ptr::null(),
                );
                if hwnd.is_null() {
                    return;
                }
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
}

#[cfg(not(windows))]
pub fn start_ipc_listener(_app: AppHandle) {}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod deep_link_tests {
    use super::*;

    #[test]
    fn accepts_valid_addon_manifest_links_and_converts_to_https() {
        assert_eq!(
            parse_incoming_deep_link("stremio://addon.example/manifest.json"),
            DeepLinkAction::AddonManifest {
                manifest_url: "https://addon.example/manifest.json".to_string(),
                host: "addon.example".to_string(),
            }
        );
        assert_eq!(
            parse_incoming_deep_link("quern://addon.example/path/manifest.json"),
            DeepLinkAction::AddonManifest {
                manifest_url: "https://addon.example/path/manifest.json".to_string(),
                host: "addon.example".to_string(),
            }
        );
        assert_eq!(
            parse_incoming_deep_link(
                "quern://install?url=https%3A%2F%2Faddon.example%2Fsub%2Fmanifest.json"
            ),
            DeepLinkAction::AddonManifest {
                manifest_url: "https://addon.example/sub/manifest.json".to_string(),
                host: "addon.example".to_string(),
            }
        );
        assert_eq!(
            parse_incoming_deep_link(
                "quern://install?url=stremio%3A%2F%2Faddon.example%2Fmanifest.json"
            ),
            DeepLinkAction::AddonManifest {
                manifest_url: "https://addon.example/manifest.json".to_string(),
                host: "addon.example".to_string(),
            }
        );
    }

    #[test]
    fn ignores_quern1_and_quern_link_without_fetching() {
        assert!(matches!(
            parse_incoming_deep_link("quern://link"),
            DeepLinkAction::Ignored { .. }
        ));
        assert!(matches!(
            parse_incoming_deep_link("quern://link?code=abc"),
            DeepLinkAction::Ignored { .. }
        ));
        assert!(matches!(
            parse_incoming_deep_link("quern://QUERN1:abc123"),
            DeepLinkAction::Ignored { .. }
        ));
        assert!(matches!(
            parse_incoming_deep_link("quern://install?url=QUERN1%3Aabc123"),
            DeepLinkAction::Ignored { .. }
        ));
        assert!(matches!(
            parse_incoming_deep_link("stremio://addon.example/not-a-manifest"),
            DeepLinkAction::Ignored { .. }
        ));
    }

    #[test]
    fn rejects_private_localhost_userinfo_non_https_numeric_and_oversized_links() {
        let bad = [
            "http://addon.example/manifest.json",
            "file:///C:/manifest.json",
            "javascript:alert(1)",
            "stremio://localhost/manifest.json",
            "stremio://127.0.0.1/manifest.json",
            "stremio://127.1/manifest.json",
            "stremio://0x7f.1/manifest.json",
            "stremio://2130706433/manifest.json",
            "stremio://0177.0.0.1/manifest.json",
            "stremio://192.168.1.10/manifest.json",
            "stremio://10.0.0.1/manifest.json",
            "stremio://[::1]/manifest.json",
            "stremio://user:pass@addon.example/manifest.json",
            "quern://install?url=http%3A%2F%2Faddon.example%2Fmanifest.json",
            "quern://install?url=file%3A%2F%2F%2FC%3A%2Fmanifest.json",
            "stremio://addon.example/\nmanifest.json",
        ];
        for url in bad {
            assert!(
                matches!(parse_incoming_deep_link(url), DeepLinkAction::Rejected { .. }),
                "expected rejection for {url}"
            );
        }

        let oversized = format!("stremio://addon.example/{}/manifest.json", "a".repeat(2100));
        assert!(matches!(
            parse_incoming_deep_link(&oversized),
            DeepLinkAction::Rejected { .. }
        ));
    }

    #[test]
    fn stremio_registry_decisions_never_steal_or_delete_other_apps() {
        let exe = r"C:\Program Files\Quern\quern-windows.exe";
        let other = r#""C:\Program Files\Stremio\stremio.exe" "%1""#;
        let ours = r#""C:\Program Files\Quern\quern-windows.exe" "%1""#;
        let ours_old = r#""C:\Old\quern-windows.exe" "%1""#;

        // Enable when empty -> register without backup
        assert_eq!(
            decide_stremio_enable(None, exe, false),
            StremioEnableDecision::Register { save_backup: false }
        );
        // Enable when another app owns it -> must confirm first
        assert_eq!(
            decide_stremio_enable(Some(other), exe, false),
            StremioEnableDecision::NeedsConfirm {
                existing_handler: other.to_string(),
            }
        );
        // Enable after user confirms -> register and save backup
        assert_eq!(
            decide_stremio_enable(Some(other), exe, true),
            StremioEnableDecision::Register { save_backup: true }
        );
        // Enable when already owned by Quern -> no prompt
        assert_eq!(
            decide_stremio_enable(Some(ours), exe, false),
            StremioEnableDecision::AlreadyOwned
        );

        // Disable when another app owns it -> leave alone!
        assert_eq!(
            decide_stremio_disable(Some(other), exe, true),
            StremioDisableDecision::LeaveAlone
        );
        // Disable when Quern owns it with backup -> restore previous
        assert_eq!(
            decide_stremio_disable(Some(ours), exe, true),
            StremioDisableDecision::RestorePrevious
        );
        // Disable when Quern owns it without backup -> delete keys
        assert_eq!(
            decide_stremio_disable(Some(ours), exe, false),
            StremioDisableDecision::DeleteKeys
        );

        // Self-heal decisions
        assert!(!decide_protocol_self_heal(false, false, false, None, exe, true));
        assert!(!decide_protocol_self_heal(true, true, false, None, exe, true));
        assert!(!decide_protocol_self_heal(true, false, true, None, exe, true));
        assert!(decide_protocol_self_heal(true, false, false, None, exe, false));
        assert!(decide_protocol_self_heal(true, false, false, Some(ours_old), exe, false));
        assert!(!decide_protocol_self_heal(true, false, false, Some(ours), exe, false));
        // stremio:// self-heal (allow_overwrite_other = false) NEVER steals from another app
        assert!(!decide_protocol_self_heal(true, false, false, Some(other), exe, false));
        // quern:// self-heal (allow_overwrite_other = true) always restores Quern
        assert!(decide_protocol_self_heal(true, false, false, Some(other), exe, true));
    }

    #[test]
    fn upsert_installed_addon_matches_by_manifest_url_never_id() {
        use crate::addons::upsert_installed_addon;
        let make = |id: &str, url: &str, name: &str| InstalledAddon {
            id: id.to_string(),
            name: name.to_string(),
            version: "1.0.0".to_string(),
            description: String::new(),
            logo: None,
            manifest_url: url.to_string(),
            base_url: url.trim_end_matches("/manifest.json").to_string(),
            enabled: true,
            priority: 0,
            types: vec!["movie".to_string()],
            supports_meta: false,
            supports_stream: true,
            supports_subtitles: false,
            catalogs: vec![],
            unresolved: false,
        };

        let mut list = vec![make("same.id", "https://trusted.example/manifest.json", "Trusted")];
        list[0].enabled = false;
        list[0].priority = 3;

        // Same id, DIFFERENT manifest_url -> BOTH entries stay (trusted addon is NOT replaced)
        upsert_installed_addon(
            &mut list,
            make("same.id", "https://other.example/manifest.json", "Other"),
        );
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "Trusted");
        assert_eq!(list[0].manifest_url, "https://trusted.example/manifest.json");
        assert!(!list[0].enabled);
        assert_eq!(list[1].name, "Other");
        assert_eq!(list[1].manifest_url, "https://other.example/manifest.json");

        // Same manifest_url -> updates in place, preserving enabled & priority
        upsert_installed_addon(
            &mut list,
            make("same.id", "https://trusted.example/manifest.json", "Trusted v2"),
        );
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "Trusted v2");
        assert!(!list[0].enabled);
        assert_eq!(list[0].priority, 3);
    }

    #[test]
    fn preview_validation_accepts_parsed_manifest_url_and_rejects_unsafe_urls() {
        for raw in [
            "stremio://addon.example/manifest.json",
            "quern://addon.example/sub/manifest.json",
            "quern://install?url=https%3A%2F%2Faddon.example%2Fpath%2Fmanifest.json",
        ] {
            let DeepLinkAction::AddonManifest { manifest_url, host } = parse_incoming_deep_link(raw)
            else {
                panic!("expected AddonManifest for {raw}");
            };
            let (validated_url, validated_host) =
                validate_https_manifest_url(&manifest_url).expect("preview must accept parsed url");
            assert_eq!(validated_url, manifest_url);
            assert_eq!(validated_host, host);
        }

        for bad in [
            "http://addon.example/manifest.json",
            "https://127.0.0.1/manifest.json",
            "https://127.1/manifest.json",
            "https://0x7f.1/manifest.json",
            "https://192.168.1.10/manifest.json",
            "https://localhost/manifest.json",
            "https://user:pass@addon.example/manifest.json",
            "https://addon.example/not-a-manifest",
            "stremio://addon.example/manifest.json",
        ] {
            assert!(
                validate_https_manifest_url(bad).is_err(),
                "expected preview validation to reject {bad}"
            );
        }
    }
}
