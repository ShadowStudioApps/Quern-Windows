use crate::crypto::{b64url_decode, b64url_encode, derive_keys, normalize_email};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

// Public Supabase config matching Quern Android (Row Level Security enforces per-user isolation).
pub(crate) const SUPABASE_URL: &str = "https://xgmrkjtwghmiipfaista.supabase.co";
pub(crate) const PUBLISHABLE_KEY: &str = "sb_publishable_kjluxzYoZc51QHgtJPwtLA_Ybor3Uax";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccountSession {
    pub email: String,
    pub user_id: String,
    pub access_token: String,
    pub refresh_token: String,
    pub enc_key_b64: String,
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

    let session = StoredAccountSession {
        email: clean_email,
        user_id,
        access_token,
        refresh_token,
        enc_key_b64: b64url_encode(&derived.enc_key),
    };
    save_session(config_dir, &session)?;
    Ok(session)
}

pub(crate) async fn refresh_access_token(
    client: &Client,
    config_dir: &PathBuf,
    session: &StoredAccountSession,
) -> Result<StoredAccountSession, String> {
    if session.refresh_token.is_empty() {
        return Err("Session expired; please sign in again".to_string());
    }
    let url = format!("{SUPABASE_URL}/auth/v1/token?grant_type=refresh_token");
    let body = serde_json::json!({ "refresh_token": session.refresh_token });
    let resp = client
        .post(&url)
        .header("apikey", PUBLISHABLE_KEY)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Network error refreshing session: {e}"))?;

    if !resp.status().is_success() {
        return Err("Session expired; please sign in again".to_string());
    }
    let root: Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut updated = session.clone();
    if let Some(at) = root["access_token"].as_str() {
        updated.access_token = at.to_string();
    }
    if let Some(rt) = root["refresh_token"].as_str() {
        updated.refresh_token = rt.to_string();
    }
    save_session(config_dir, &updated)?;
    Ok(updated)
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
}
