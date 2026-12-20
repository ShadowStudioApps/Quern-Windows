use crate::crypto::{b64url_decode, b64url_encode, derive_keys, normalize_email};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use tokio::sync::Mutex as AsyncMutex;

// Public Supabase config matching Quern Android (Row Level Security enforces per-user isolation).
pub(crate) const SUPABASE_URL: &str = "https://xgmrkjtwghmiipfaista.supabase.co";
pub(crate) const PUBLISHABLE_KEY: &str = "sb_publishable_kjluxzYoZc51QHgtJPwtLA_Ybor3Uax";

/// S3: Global async mutex serializing all refresh-token requests so concurrent 401s
/// trigger exactly one refresh call and never reuse a stale refresh_token.
static REFRESH_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn refresh_lock() -> &'static AsyncMutex<()> {
    REFRESH_LOCK.get_or_init(|| AsyncMutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccountSession {
    pub email: String,
    pub user_id: String,
    pub access_token: String,
    pub refresh_token: String,
    pub enc_key_b64: String,
    /// S1: Set ONLY when /auth/v1/token rejects a refresh with `invalid_grant` (HTTP 400/401).
    #[serde(default)]
    pub needs_reauth: bool,
    /// Server `user.last_sign_in_at` epoch ms, used by PasswordRecovery to reject newer/undated rows.
    #[serde(default)]
    pub signed_in_at_ms: u64,
    /// Incremented on every fresh sign-in / re-auth grant so FreshStartOffer stays bound to this login.
    #[serde(default)]
    pub session_generation: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicFreshStartOffer {
    pub generation: u64,
    pub revisions: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PublicAccountState {
    pub is_signed_in: bool,
    pub email: String,
    pub user_id: String,
    pub last_sync_at: u64,
    pub synced_addons_count: usize,
    pub synced_profiles_count: usize,
    #[serde(default)]
    pub needs_reauth: bool,
    #[serde(default)]
    pub key_mismatch: bool,
    #[serde(default)]
    pub fresh_start_offer: Option<PublicFreshStartOffer>,
}

/// Parses Supabase/PostgreSQL timestamps such as `2026-11-23T10:15:30.123456+00:00`,
/// `2026-11-23T10:15:30Z`, or `2026-11-23 10:15:30+02:00`; returns `0` when invalid/missing.
/// Exact port of Android `QuernAccount.parseServerTime`.
pub fn parse_server_time_ms(text: Option<&str>) -> u64 {
    let Some(raw) = text.map(str::trim).filter(|s| !s.is_empty()) else {
        return 0;
    };
    let s = raw.replace(' ', "T");
    // Must start with YYYY-MM-DDTHH:MM:SS
    if s.len() < 19 {
        return 0;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
        return 0;
    }
    let year: i64 = s[0..4].parse().ok().unwrap_or(0);
    let month: u32 = s[5..7].parse().ok().unwrap_or(0);
    let day: u32 = s[8..10].parse().ok().unwrap_or(0);
    let hour: i64 = s[11..13].parse().ok().unwrap_or(-1);
    let min: i64 = s[14..16].parse().ok().unwrap_or(-1);
    let sec: i64 = s[17..19].parse().ok().unwrap_or(-1);
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour) || !(0..=59).contains(&min) || !(0..=60).contains(&sec)
    {
        return 0;
    }
    // Strip optional fractional seconds (e.g. `.123456`)
    let mut rest = &s[19..];
    if let Some(after_dot) = rest.strip_prefix('.') {
        let end = after_dot
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(after_dot.len());
        rest = &after_dot[end..];
    }
    let offset_secs: i64 = if rest.is_empty() || rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) && &rest[3..4] == ":" {
        let sign: i64 = if rest.starts_with('-') { -1 } else { 1 };
        let oh: i64 = match rest[1..3].parse() { Ok(v) => v, Err(_) => return 0 };
        let om: i64 = match rest[4..6].parse() { Ok(v) => v, Err(_) => return 0 };
        if oh > 23 || om > 59 { return 0; }
        sign * (oh * 3600 + om * 60)
    } else if rest.len() == 3 && (rest.starts_with('+') || rest.starts_with('-')) {
        let sign: i64 = if rest.starts_with('-') { -1 } else { 1 };
        let oh: i64 = match rest[1..3].parse() { Ok(v) => v, Err(_) => return 0 };
        if oh > 23 { return 0; }
        sign * oh * 3600
    } else {
        return 0;
    };

    // Howard Hinnant days_from_civil (exact Gregorian calendar -> Unix days)
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m = month as i64;
    let d = day as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    let days = era * 146_097 + doe - 719_468;
    let utc_secs = days * 86_400 + hour * 3600 + min * 60 + sec - offset_secs;
    if utc_secs <= 0 {
        0
    } else {
        (utc_secs as u64).saturating_mul(1000)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RefreshError {
    /// Only `invalid_grant` on HTTP 400/401 triggers `needs_reauth`.
    SessionExpired(String),
    /// Network errors, 5xx, 429, or other non-invalid_grant responses keep the session valid.
    Retryable(String),
}

impl std::fmt::Display for RefreshError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RefreshError::SessionExpired(m) | RefreshError::Retryable(m) => f.write_str(m),
        }
    }
}

/// S2: Returns true ONLY when HTTP status is 400 or 401 AND the response body indicates `invalid_grant`.
pub(crate) fn is_invalid_grant_response(status: u16, body: &str) -> bool {
    if status != 400 && status != 401 {
        return false;
    }
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        for key in ["error", "error_code", "code", "error_description", "msg", "message"] {
            if let Some(s) = v.get(key).and_then(|x| x.as_str()) {
                if s.to_ascii_lowercase().contains("invalid_grant") {
                    return true;
                }
            }
        }
        return false;
    }
    body.to_ascii_lowercase().contains("invalid_grant")
}

const DPAPI_PREFIX: &str = "dpapi-v1.";

#[cfg(windows)]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(plaintext.len()).map_err(|_| "Session payload too large".to_string())?,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return Err("Failed to protect account session with Windows DPAPI".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let protected = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Ok(protected)
}

#[cfg(windows)]
fn dpapi_unprotect(ciphertext: &[u8]) -> Option<Vec<u8>> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(ciphertext.len()).ok()?,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return None;
    }
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
    let plain = slice.to_vec();
    unsafe {
        LocalFree(out_blob.pbData as _);
    }
    Some(plain)
}

#[cfg(not(windows))]
fn dpapi_protect(_plaintext: &[u8]) -> Result<Vec<u8>, String> {
    Err("Windows DPAPI is only available on Windows".to_string())
}

#[cfg(not(windows))]
fn dpapi_unprotect(_ciphertext: &[u8]) -> Option<Vec<u8>> {
    None
}

/// Encrypts a UTF-8 string using Windows DPAPI (`dpapi-v1.<base64url>`), matching account session storage.
pub(crate) fn dpapi_protect_string(plain: &str) -> Result<String, String> {
    let protected = dpapi_protect(plain.as_bytes())?;
    Ok(format!("{DPAPI_PREFIX}{}", b64url_encode(&protected)))
}

/// Decrypts a `dpapi-v1.<base64url>` string using Windows DPAPI.
pub(crate) fn dpapi_unprotect_string(stored: &str) -> Option<String> {
    let encoded = stored.trim().strip_prefix(DPAPI_PREFIX)?;
    let protected = b64url_decode(encoded).ok()?;
    let plain_bytes = dpapi_unprotect(&protected)?;
    String::from_utf8(plain_bytes).ok()
}

fn session_file_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("account_session.json")
}

pub fn load_session(config_dir: &PathBuf) -> Option<StoredAccountSession> {
    let raw = fs::read_to_string(session_file_path(config_dir)).ok()?;
    let trimmed = raw.trim();
    if let Some(encoded) = trimmed.strip_prefix(DPAPI_PREFIX) {
        let protected = b64url_decode(encoded).ok()?;
        let plain_bytes = dpapi_unprotect(&protected)?;
        return serde_json::from_slice::<StoredAccountSession>(&plain_bytes).ok();
    }
    // Migrate legacy plain-text JSON session on first read: parse, re-save encrypted, overwrite plain file.
    if trimmed.starts_with('{') {
        let session = serde_json::from_str::<StoredAccountSession>(trimmed).ok()?;
        let _ = save_session(config_dir, &session);
        return Some(session);
    }
    None
}

pub fn save_session(config_dir: &PathBuf, session: &StoredAccountSession) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    let protected = dpapi_protect(&json)?;
    let encoded = format!("{DPAPI_PREFIX}{}", b64url_encode(&protected));
    let path = session_file_path(config_dir);
    let tmp = config_dir.join("account_session.json.tmp");
    fs::write(&tmp, encoded).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

pub fn clear_session(config_dir: &PathBuf) {
    let _ = fs::remove_file(session_file_path(config_dir));
    let _ = fs::remove_file(config_dir.join("account_session.json.tmp"));
}

pub async fn sign_in_email_password(
    client: &Client,
    config_dir: &PathBuf,
    email: String,
    password: String,
) -> Result<StoredAccountSession, String> {
    let clean_email = normalize_email(&email);
    if !clean_email.contains('@') || !clean_email.contains('.') {
        return Err("Invalid email address".to_string());
    }
    if password.len() < 8 {
        return Err("Password must be at least 8 characters".to_string());
    }

    let email_for_kdf = clean_email.clone();
    let pass_for_kdf = password.clone();
    let derived = tokio::task::spawn_blocking(move || derive_keys(&email_for_kdf, &pass_for_kdf))
        .await
        .map_err(|e| format!("Key derivation failed: {e}"))?;

    let url = format!("{SUPABASE_URL}/auth/v1/token?grant_type=password");
    let body = serde_json::json!({
        "email": clean_email,
        "password": derived.auth_secret,
    });

    let resp = client
        .post(&url)
        .header("apikey", PUBLISHABLE_KEY)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let msg = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("error_description")
                    .or_else(|| v.get("msg"))
                    .or_else(|| v.get("message"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| format!("Sign-in failed ({status})"));
        return Err(msg);
    }

    let root: Value = serde_json::from_str(&text).map_err(|e| format!("Invalid auth JSON: {e}"))?;
    let access_token = root["access_token"]
        .as_str()
        .ok_or("Missing access_token")?
        .to_string();
    let refresh_token = root["refresh_token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let user_id = root["user"]["id"]
        .as_str()
        .ok_or("Missing user id")?
        .to_string();

    let prev_gen = load_session(config_dir).map(|s| s.session_generation).unwrap_or(0);
    let signed_in_at_ms = parse_server_time_ms(root["user"]["last_sign_in_at"].as_str());
    let session = StoredAccountSession {
        email: clean_email,
        user_id,
        access_token,
        refresh_token,
        enc_key_b64: b64url_encode(&derived.enc_key),
        needs_reauth: false,
        signed_in_at_ms,
        session_generation: prev_gen.saturating_add(1),
    };
    save_session(config_dir, &session)?;
    Ok(session)
}

/// A2: Re-authenticates an expired or key-mismatch session using the stored email and password.
/// - Same password & same `user_id`: saves new tokens, clears `needs_reauth`, keeps `enc_key_b64`,
///   updates `signed_in_at_ms` and increments `session_generation`.
/// - Changed password (different `derived.enc_key`) accepted by server for the SAME `user_id`:
///   saves the new tokens & new `enc_key_b64`, updates `signed_in_at_ms` and increments
///   `session_generation`, clears `needs_reauth`, and leaves `sync_meta.key_fingerprint` untouched
///   (still holding the OLD key's fingerprint) so `PasswordRecovery::reconcile` verifies all private
///   rows before ANY encrypted push.
/// - Wrong password (server rejects) or different `user_id`: refuses without modifying disk state.
pub(crate) async fn reauthenticate_same_account_at(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    password: String,
) -> Result<StoredAccountSession, String> {
    let existing = load_session(config_dir)
        .ok_or_else(|| "No active session to re-authenticate".to_string())?;
    if password.len() < 8 {
        return Err("Password must be at least 8 characters".to_string());
    }

    let clean_email = normalize_email(&existing.email);
    let email_for_kdf = clean_email.clone();
    let pass_for_kdf = password.clone();
    let derived = tokio::task::spawn_blocking(move || derive_keys(&email_for_kdf, &pass_for_kdf))
        .await
        .map_err(|e| format!("Key derivation failed: {e}"))?;

    let url = format!("{base_url}/auth/v1/token?grant_type=password");
    let body = serde_json::json!({
        "email": clean_email,
        "password": derived.auth_secret,
    });

    let resp = client
        .post(&url)
        .header("apikey", PUBLISHABLE_KEY)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let msg = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("error_description")
                    .or_else(|| v.get("msg"))
                    .or_else(|| v.get("message"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| format!("Sign-in failed ({status})"));
        return Err(msg);
    }

    let root: Value = serde_json::from_str(&text).map_err(|e| format!("Invalid auth JSON: {e}"))?;
    let returned_user_id = root["user"]["id"]
        .as_str()
        .ok_or("Missing user id")?;
    if returned_user_id != existing.user_id {
        return Err(
            "This sign-in returned a different account. Please use Sign Out first to switch accounts."
                .to_string(),
        );
    }

    let access_token = root["access_token"]
        .as_str()
        .ok_or("Missing access_token")?
        .to_string();
    let refresh_token = root["refresh_token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let signed_in_at_ms = parse_server_time_ms(root["user"]["last_sign_in_at"].as_str());
    let stored_enc_key = b64url_decode(&existing.enc_key_b64).unwrap_or_default();
    let same_key = crate::pin::constant_time_eq(&derived.enc_key, &stored_enc_key);

    let updated = StoredAccountSession {
        email: existing.email,
        user_id: existing.user_id,
        access_token,
        refresh_token,
        enc_key_b64: if same_key {
            existing.enc_key_b64
        } else {
            b64url_encode(&derived.enc_key)
        },
        needs_reauth: false,
        signed_in_at_ms,
        session_generation: existing.session_generation.saturating_add(1),
    };
    save_session(config_dir, &updated)?;
    Ok(updated)
}

pub async fn reauthenticate_same_account(
    client: &Client,
    config_dir: &PathBuf,
    password: String,
) -> Result<StoredAccountSession, String> {
    reauthenticate_same_account_at(SUPABASE_URL, client, config_dir, password).await
}

/// S2 & S3: Serialized refresh token exchange.
/// - Holds `REFRESH_LOCK` across reload -> check -> HTTP refresh -> save.
/// - If disk already holds a newer `access_token` than `failed_session.access_token`, reuses it
///   without calling `/auth/v1/token`.
/// - Marks `needs_reauth = true` on disk ONLY on HTTP 400/401 with `invalid_grant`.
/// - Network errors and 5xx leave the session untouched and return `RefreshError::Retryable`.
pub(crate) async fn refresh_access_token_at(
    base_url: &str,
    client: &Client,
    config_dir: &PathBuf,
    failed_session: &StoredAccountSession,
) -> Result<StoredAccountSession, RefreshError> {
    let _guard = refresh_lock().lock().await;

    let disk_session = load_session(config_dir).unwrap_or_else(|| failed_session.clone());
    // Another concurrent request already refreshed this session -> reuse disk session!
    if !disk_session.needs_reauth && disk_session.access_token != failed_session.access_token {
        return Ok(disk_session);
    }
    if disk_session.needs_reauth {
        return Err(RefreshError::SessionExpired(
            "Session expired — enter your password to sign in again.".to_string(),
        ));
    }
    if disk_session.refresh_token.is_empty() {
        let mut flagged = disk_session;
        flagged.needs_reauth = true;
        let _ = save_session(config_dir, &flagged);
        return Err(RefreshError::SessionExpired(
            "Session expired — enter your password to sign in again.".to_string(),
        ));
    }

    let url = format!("{base_url}/auth/v1/token?grant_type=refresh_token");
    let body = serde_json::json!({ "refresh_token": disk_session.refresh_token });
    let resp = client
        .post(&url)
        .header("apikey", PUBLISHABLE_KEY)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| RefreshError::Retryable(format!("Network error refreshing session: {e}")))?;

    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        if is_invalid_grant_response(status, &text) {
            let mut flagged = disk_session;
            flagged.needs_reauth = true;
            let _ = save_session(config_dir, &flagged);
            return Err(RefreshError::SessionExpired(
                "Session expired — enter your password to sign in again.".to_string(),
            ));
        }
        return Err(RefreshError::Retryable(format!(
            "Network error refreshing session (HTTP {status}). Please retry."
        )));
    }

    let root: Value = serde_json::from_str(&text)
        .map_err(|e| RefreshError::Retryable(format!("Invalid refresh response: {e}")))?;
    let mut updated = disk_session;
    if let Some(at) = root["access_token"].as_str() {
        updated.access_token = at.to_string();
    }
    if let Some(rt) = root["refresh_token"].as_str() {
        updated.refresh_token = rt.to_string();
    }
    updated.needs_reauth = false;
    save_session(config_dir, &updated).map_err(RefreshError::Retryable)?;
    Ok(updated)
}

pub(crate) async fn refresh_access_token(
    client: &Client,
    config_dir: &PathBuf,
    session: &StoredAccountSession,
) -> Result<StoredAccountSession, RefreshError> {
    refresh_access_token_at(SUPABASE_URL, client, config_dir, session).await
}

#[cfg(all(test, windows))]
mod dpapi_session_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("quern_dpapi_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn migrates_plaintext_session_to_dpapi_and_handles_corruption_as_signed_out() {
        let dir = make_temp_dir("migrate");
        let dummy = StoredAccountSession {
            email: "you@example.com".to_string(),
            user_id: "00000000-0000-0000-0000-000000000001".to_string(),
            access_token: "dummy-access-token-not-real".to_string(),
            refresh_token: "dummy-refresh-token-not-real".to_string(),
            enc_key_b64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string(),
            needs_reauth: false,
            signed_in_at_ms: 0,
            session_generation: 0,
        };

        // 1. Write legacy plain-text JSON
        let plain_json = serde_json::to_string_pretty(&dummy).expect("serialize dummy");
        fs::write(session_file_path(&dir), &plain_json).expect("write legacy plain file");

        // 2. First load migrates to DPAPI in place
        let loaded = load_session(&dir).expect("load should succeed and migrate");
        assert_eq!(loaded.email, dummy.email);
        assert_eq!(loaded.access_token, dummy.access_token);
        assert_eq!(loaded.refresh_token, dummy.refresh_token);
        assert_eq!(loaded.enc_key_b64, dummy.enc_key_b64);

        // 3. On-disk file is now DPAPI-encrypted and does not contain plaintext tokens/keys
        let on_disk = fs::read_to_string(session_file_path(&dir)).expect("read migrated file");
        assert!(on_disk.starts_with(DPAPI_PREFIX));
        assert!(!on_disk.contains("dummy-access-token-not-real"));
        assert!(!on_disk.contains("dummy-refresh-token-not-real"));
        assert!(!on_disk.contains("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));

        // 4. Subsequent load decrypts DPAPI cleanly
        let loaded2 = load_session(&dir).expect("second load decrypts dpapi");
        assert_eq!(loaded2.email, dummy.email);
        assert_eq!(loaded2.access_token, dummy.access_token);

        // 5. Corrupted ciphertext returns None (signed out) instead of crashing
        fs::write(session_file_path(&dir), "dpapi-v1.not_valid_dpapi_blob").expect("write corrupt");
        assert!(load_session(&dir).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    async fn spawn_mock_auth_server(
        status: u16,
        body: String,
        delay_ms: u64,
    ) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>, tokio::task::JoinHandle<()>) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                hits_srv.fetch_add(1, Ordering::SeqCst);
                let mut buf = vec![0u8; 8192];
                let _ = sock.read(&mut buf).await;
                if delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                }
                let reason = match status {
                    200 => "OK",
                    400 => "Bad Request",
                    401 => "Unauthorized",
                    _ => "Server Error",
                };
                let resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        (format!("http://{addr}"), hits, handle)
    }

    fn dummy_session() -> StoredAccountSession {
        StoredAccountSession {
            email: "you@example.com".to_string(),
            user_id: "00000000-0000-0000-0000-000000000001".to_string(),
            access_token: "old-access-token".to_string(),
            refresh_token: "old-refresh-token".to_string(),
            enc_key_b64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string(),
            needs_reauth: false,
            signed_in_at_ms: 0,
            session_generation: 0,
        }
    }

    #[tokio::test]
    async fn s1_invalid_grant_marks_needs_reauth_and_keeps_session() {
        let dir = make_temp_dir("s1_invalid_grant");
        let sess = dummy_session();
        save_session(&dir, &sess).unwrap();

        let (base_url, _hits, srv) = spawn_mock_auth_server(
            400,
            r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token"}"#.to_string(),
            0,
        )
        .await;
        let err = refresh_access_token_at(&base_url, &Client::new(), &dir, &sess)
            .await
            .expect_err("expected SessionExpired");
        assert!(matches!(err, RefreshError::SessionExpired(_)));

        let after = load_session(&dir).expect("session MUST stay on disk");
        assert!(after.needs_reauth);
        assert_eq!(after.user_id, sess.user_id);
        assert_eq!(after.enc_key_b64, sess.enc_key_b64);

        srv.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn s2_server_5xx_is_retryable_and_never_marks_expired() {
        let dir = make_temp_dir("s2_5xx");
        let sess = dummy_session();
        save_session(&dir, &sess).unwrap();

        let (base_url, _hits, srv) =
            spawn_mock_auth_server(503, r#"{"error":"temporarily_unavailable"}"#.to_string(), 0)
                .await;
        let err = refresh_access_token_at(&base_url, &Client::new(), &dir, &sess)
            .await
            .expect_err("expected Retryable");
        assert!(matches!(err, RefreshError::Retryable(_)));

        let after = load_session(&dir).expect("session stays on disk");
        assert!(!after.needs_reauth);

        srv.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn s3_two_concurrent_401_refreshes_make_exactly_one_token_call() {
        use std::sync::atomic::Ordering;
        let dir = make_temp_dir("s3_concurrent");
        let sess = dummy_session();
        save_session(&dir, &sess).unwrap();

        let (base_url, hits, srv) = spawn_mock_auth_server(
            200,
            r#"{"access_token":"new-access-token","refresh_token":"new-refresh-token"}"#.to_string(),
            80,
        )
        .await;
        let c1 = Client::new();
        let c2 = Client::new();
        let b1 = base_url.clone();
        let b2 = base_url.clone();
        let d1 = dir.clone();
        let d2 = dir.clone();
        let s1 = sess.clone();
        let s2 = sess.clone();
        let (r1, r2) = tokio::join!(
            refresh_access_token_at(&b1, &c1, &d1, &s1),
            refresh_access_token_at(&b2, &c2, &d2, &s2)
        );
        let u1 = r1.expect("first refresh succeeds");
        let u2 = r2.expect("second refresh reuses disk session");
        assert_eq!(u1.access_token, "new-access-token");
        assert_eq!(u2.access_token, "new-access-token");
        assert_eq!(hits.load(Ordering::SeqCst), 1, "must hit /auth/v1/token exactly once");

        srv.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn s1_reauth_same_user_keeps_state_and_different_user_is_refused() {
        let dir = make_temp_dir("s1_reauth");
        let mut sess = dummy_session();
        sess.enc_key_b64 = b64url_encode(&derive_keys(&sess.email, "password123").enc_key);
        sess.needs_reauth = true;
        save_session(&dir, &sess).unwrap();
        let marker_path = dir.join("sync_meta.json");
        fs::write(&marker_path, r#"{"dirtyPinProfiles":{"main":123}}"#).unwrap();

        // 1. Different user_id MUST be refused without modifying session or dirty marker
        let (bad_url, _h1, s_bad) = spawn_mock_auth_server(
            200,
            r#"{"access_token":"x","refresh_token":"y","user":{"id":"different-user-id"}}"#.to_string(),
            0,
        )
        .await;
        let err = reauthenticate_same_account_at(&bad_url, &Client::new(), &dir, "password123".to_string())
            .await
            .expect_err("different user must be refused");
        assert!(err.to_lowercase().contains("sign out"));
        assert!(load_session(&dir).unwrap().needs_reauth);
        s_bad.abort();

        // 2. Same user_id updates tokens, clears needs_reauth, preserves enc_key_b64 & dirty map
        let (ok_url, _h2, s_ok) = spawn_mock_auth_server(
            200,
            r#"{"access_token":"reauth-at","refresh_token":"reauth-rt","user":{"id":"00000000-0000-0000-0000-000000000001"}}"#.to_string(),
            0,
        )
        .await;
        let updated = reauthenticate_same_account_at(&ok_url, &Client::new(), &dir, "password123".to_string())
            .await
            .expect("same user reauth succeeds");
        assert!(!updated.needs_reauth);
        assert_eq!(updated.access_token, "reauth-at");
        assert_eq!(updated.enc_key_b64, sess.enc_key_b64);
        assert_eq!(
            fs::read_to_string(&marker_path).unwrap(),
            r#"{"dirtyPinProfiles":{"main":123}}"#
        );
        s_ok.abort();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_supabase_server_timestamps() {
        assert_eq!(parse_server_time_ms(Some("2026-11-23T10:15:30.123456+00:00")), 1795428930000);
        assert_eq!(parse_server_time_ms(Some("2026-11-23 12:15:30+02:00")), 1795428930000);
        assert_eq!(parse_server_time_ms(Some("2026-11-23T10:15:30Z")), 1795428930000);
        assert_eq!(parse_server_time_ms(Some("not-a-timestamp")), 0);
        assert_eq!(parse_server_time_ms(None), 0);
    }

    #[tokio::test]
    async fn a2_reauth_changed_password_updates_key_and_preserves_recovery_state() {
        use std::sync::atomic::Ordering;
        let dir = make_temp_dir("a2_changed_pw");
        let mut sess = dummy_session();
        let old_key = derive_keys(&sess.email, "old-password-1").enc_key;
        let new_key = derive_keys(&sess.email, "new-password-2").enc_key;
        sess.enc_key_b64 = b64url_encode(&old_key);
        sess.needs_reauth = true;
        sess.session_generation = 2;
        save_session(&dir, &sess).unwrap();

        // 1. Server rejects wrong password -> disk untouched, needs_reauth stays true
        let (bad_url, _h_bad, s_bad) = spawn_mock_auth_server(
            400,
            r#"{"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#.to_string(),
            0,
        )
        .await;
        let _ = reauthenticate_same_account_at(
            &bad_url,
            &Client::new(),
            &dir,
            "wrong-password".to_string(),
        )
        .await
        .expect_err("wrong password must fail");
        let after_bad = load_session(&dir).unwrap();
        assert!(after_bad.needs_reauth);
        assert_eq!(after_bad.enc_key_b64, sess.enc_key_b64);
        s_bad.abort();

        // 2. Server accepts changed password for SAME user_id -> saves new key, bumps generation,
        //    parses last_sign_in_at, and leaves sync_meta untouched for PasswordRecovery
        let marker_path = dir.join("sync_meta.json");
        let old_meta_json = r#"{"deviceId":"abcdefghijkl","keyFingerprint":"old-fp-marker"}"#;
        fs::write(&marker_path, old_meta_json).unwrap();

        let (ok_url, hits, s_ok) = spawn_mock_auth_server(
            200,
            r#"{"access_token":"new-at","refresh_token":"new-rt","user":{"id":"00000000-0000-0000-0000-000000000001","last_sign_in_at":"2026-11-23T10:15:30Z"}}"#.to_string(),
            0,
        )
        .await;
        let updated = reauthenticate_same_account_at(
            &ok_url,
            &Client::new(),
            &dir,
            "new-password-2".to_string(),
        )
        .await
        .expect("changed password accepted by server must succeed");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert!(!updated.needs_reauth);
        assert_eq!(updated.access_token, "new-at");
        assert_eq!(updated.enc_key_b64, b64url_encode(&new_key));
        assert_ne!(updated.enc_key_b64, sess.enc_key_b64);
        assert_eq!(updated.session_generation, 3);
        assert_eq!(updated.signed_in_at_ms, 1795428930000);
        // Existing sync_meta.keyFingerprint MUST stay untouched so PasswordRecovery runs next!
        assert_eq!(fs::read_to_string(&marker_path).unwrap(), old_meta_json);

        s_ok.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}
