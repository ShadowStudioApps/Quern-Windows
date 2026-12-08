use crate::addons::{fetch_manifest_with_client, InstalledAddon};
use crate::crypto::{b64url_decode, b64url_encode, decrypt_v1, derive_keys, normalize_email};
use crate::plugins::{fetch_and_validate_repo_manifest, PluginRepository};
use crate::{FavoriteItem, HomeCollection, UserProfile, WatchProgressItem};
use futures::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

// Public Supabase config matching Quern Android (Row Level Security enforces per-user isolation).
const SUPABASE_URL: &str = "https://xgmrkjtwghmiipfaista.supabase.co";
const PUBLISHABLE_KEY: &str = "sb_publishable_kjluxzYoZc51QHgtJPwtLA_Ybor3Uax";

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

#[derive(Debug, Clone)]
pub struct PulledAccountData {
    pub addons: Option<Vec<InstalledAddon>>,
    pub hidden_catalog_keys: Option<Vec<String>>,
    pub home_row_order: Option<Vec<String>>,
    pub profiles: Option<Vec<UserProfile>>,
    pub favorites: Option<Vec<FavoriteItem>>,
    pub progress: Option<Vec<WatchProgressItem>>,
    pub collections: Option<Vec<HomeCollection>>,
    pub plugin_repos: Option<Vec<PluginRepository>>,
    pub shared_theme: Option<String>,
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

async fn refresh_access_token(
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

/// Pulls addons, profiles, favorites, and progress from the signed-in Quern account.
/// Strictly read-isolated from TV/Phone settings (`settings_tv` and `settings_phone` are NEVER touched).
pub async fn pull_account_sections(
    client: &Client,
    config_dir: &PathBuf,
) -> Result<PulledAccountData, String> {
    let mut session = load_session(config_dir).ok_or("Not signed in")?;
    let enc_key_vec = b64url_decode(&session.enc_key_b64)?;
    if enc_key_vec.len() != 32 {
        return Err("Invalid stored encryption key; please sign in again".to_string());
    }
    let mut enc_key = [0u8; 32];
    enc_key.copy_from_slice(&enc_key_vec);

    let url = format!(
        "{SUPABASE_URL}/rest/v1/quern_sync_sections?user_id=eq.{}&section=in.(addons,profiles,favorites,progress,collections,plugins,settings)&select=section,revision,encrypted,payload,updated_at",
        urlencoding::encode(&session.user_id)
    );

    let mut resp = client
        .get(&url)
        .header("apikey", PUBLISHABLE_KEY)
        .header("Authorization", format!("Bearer {}", session.access_token))
        .send()
        .await
        .map_err(|e| format!("Sync network error: {e}"))?;

    if resp.status().as_u16() == 401 {
        session = refresh_access_token(client, config_dir, &session).await?;
        resp = client
            .get(&url)
            .header("apikey", PUBLISHABLE_KEY)
            .header("Authorization", format!("Bearer {}", session.access_token))
            .send()
            .await
            .map_err(|e| format!("Sync network error: {e}"))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Sync failed ({})", resp.status()));
    }

    let rows: Vec<Value> = resp.json().await.map_err(|e| format!("Sync parse error: {e}"))?;
    let mut result = PulledAccountData {
        addons: None,
        hidden_catalog_keys: None,
        home_row_order: None,
        profiles: None,
        favorites: None,
        progress: None,
        collections: None,
        plugin_repos: None,
        shared_theme: None,
    };

    for row in rows {
        let section = row["section"].as_str().unwrap_or_default();
        let encrypted = row["encrypted"].as_bool().unwrap_or(false);
        let payload_str = match row["payload"].as_str() {
            Some(s) => s.to_string(),
            None => match row.get("payload") {
                Some(v) if !v.is_null() => v.to_string(),
                _ => continue,
            },
        };

        let plain = if encrypted {
            match decrypt_v1(&payload_str, &enc_key) {
                Some(p) => p,
                None => continue,
            }
        } else {
            payload_str
        };

        let obj: Value = match serde_json::from_str(&plain) {
            Ok(v) => v,
            Err(_) => continue,
        };

        match section {
            "addons" => {
                if let Some(arr) = obj["addons"].as_array() {
                    let mut specs: Vec<(String, bool, usize)> = arr
                        .iter()
                        .enumerate()
                        .filter_map(|(idx, item)| {
                            let manifest_url = item["manifestUrl"].as_str()?.trim().to_string();
                            if manifest_url.is_empty() {
                                return None;
                            }
                            let enabled = item["enabled"].as_bool().unwrap_or(true);
                            let order = item["order"].as_u64().map(|o| o as usize).unwrap_or(idx);
                            Some((manifest_url, enabled, order))
                        })
                        .collect();
                    specs.sort_by_key(|(_, _, order)| *order);

                    let futs = specs.into_iter().enumerate().map(|(priority, (murl, enabled, _))| {
                        let c = client.clone();
                        async move {
                            match fetch_manifest_with_client(&c, &murl).await {
                                Ok(mut addon) => {
                                    addon.enabled = enabled;
                                    addon.priority = priority;
                                    Some(addon)
                                }
                                Err(_) => None,
                            }
                        }
                    });
                    let fetched: Vec<InstalledAddon> = join_all(futs).await.into_iter().flatten().collect();
                    result.addons = Some(fetched);
                }
                if let Some(hidden) = obj["hiddenCatalogKeys"].as_array() {
                    result.hidden_catalog_keys = Some(
                        hidden
                            .iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect(),
                    );
                }
                if let Some(order) = obj["homeRowOrder"].as_array() {
                    result.home_row_order = Some(
                        order
                            .iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect(),
                    );
                }
            }
            "profiles" => {
                if let Some(arr) = obj["profiles"].as_array() {
                    let parsed: Vec<UserProfile> = arr
                        .iter()
                        .filter_map(|p| {
                            let id = p["id"].as_str()?.trim().to_string();
                            let name = p["name"].as_str()?.trim().to_string();
                            if id.is_empty() || name.is_empty() {
                                return None;
                            }
                            Some(UserProfile {
                                id,
                                name,
                                avatar_color_hex: p["avatarColorHex"].as_u64().unwrap_or(0xFF345372),
                                avatar_key: p["avatarKey"].as_str().map(|s| s.to_string()),
                                avatar_url: p["avatarUrl"]
                                    .as_str()
                                    .filter(|u| u.to_lowercase().starts_with("https://"))
                                    .map(|s| s.to_string()),
                                background_key: p["backgroundKey"].as_str().map(|s| s.to_string()),
                                background_url: p["backgroundUrl"]
                                    .as_str()
                                    .filter(|u| u.to_lowercase().starts_with("https://"))
                                    .map(|s| s.to_string()),
                            })
                        })
                        .collect();
                    if !parsed.is_empty() {
                        result.profiles = Some(parsed);
                    }
                }
            }
            "favorites" => {
                if let Some(arr) = obj["items"].as_array() {
                    let parsed: Vec<FavoriteItem> = arr
                        .iter()
                        .filter(|it| !it["deleted"].as_bool().unwrap_or(false))
                        .filter_map(|it| {
                            Some(FavoriteItem {
                                profile_id: it["profileId"].as_str().unwrap_or("main").to_string(),
                                content_id: it["contentId"].as_str()?.to_string(),
                                title: it["title"].as_str().unwrap_or("Untitled").to_string(),
                                media_type: it["mediaType"].as_str().unwrap_or("movie").to_string(),
                                poster_url: it["posterUrl"].as_str().map(|s| s.to_string()),
                                backdrop_url: it["backdropUrl"].as_str().map(|s| s.to_string()),
                                year: it["year"].as_str().map(|s| s.to_string()),
                                rating: it["rating"].as_str().map(|s| s.to_string()),
                                updated_at: it["updatedAt"].as_u64().unwrap_or(0),
                            })
                        })
                        .collect();
                    result.favorites = Some(parsed);
                }
            }
            "progress" => {
                if let Some(arr) = obj["items"].as_array() {
                    let parsed: Vec<WatchProgressItem> = arr
                        .iter()
                        .filter(|it| !it["deleted"].as_bool().unwrap_or(false))
                        .filter_map(|it| {
                            Some(WatchProgressItem {
                                profile_id: it["profileId"].as_str().unwrap_or("main").to_string(),
                                content_id: it["contentId"].as_str()?.to_string(),
                                title: it["title"].as_str().unwrap_or("Untitled").to_string(),
                                media_type: it["mediaType"].as_str().unwrap_or("movie").to_string(),
                                poster_url: it["posterUrl"].as_str().map(|s| s.to_string()),
                                backdrop_url: it["backdropUrl"].as_str().map(|s| s.to_string()),
                                position_ms: it["positionMs"].as_u64().unwrap_or(0),
                                duration_ms: it["durationMs"].as_u64().unwrap_or(0),
                                episode_id: it["episodeId"].as_str().map(|s| s.to_string()),
                                episode_label: it["episodeLabel"].as_str().map(|s| s.to_string()),
                                updated_at: it["updatedAt"].as_u64().unwrap_or(0),
                            })
                        })
                        .collect();
                    result.progress = Some(parsed);
                }
            }
            "collections" => {
                if let Some(arr) = obj["collections"].as_array() {
                    let parsed: Vec<HomeCollection> = arr
                        .iter()
                        .filter_map(|c| serde_json::from_value::<HomeCollection>(c.clone()).ok())
                        .collect();
                    result.collections = Some(parsed);
                }
            }
            "plugins" => {
                if let Some(arr) = obj["repositories"].as_array() {
                    let mut specs: Vec<(String, bool, usize, Option<u64>, u64, Value)> = arr
                        .iter()
                        .enumerate()
                        .filter(|(_, r)| !r["deleted"].as_bool().unwrap_or(false))
                        .filter_map(|(idx, r)| {
                            let murl = r["manifestUrl"].as_str()?.trim().to_string();
                            if murl.is_empty() {
                                return None;
                            }
                            let enabled = r["enabled"].as_bool().unwrap_or(true);
                            let order = r["order"].as_u64().map(|o| o as usize).unwrap_or(idx);
                            let accepted_at = r["acceptedAt"].as_u64();
                            let updated_at = r["updatedAt"].as_u64().unwrap_or(0);
                            Some((murl, enabled, order, accepted_at, updated_at, r["plugins"].clone()))
                        })
                        .collect();
                    specs.sort_by_key(|(_, _, order, _, _, _)| *order);

                    let futs = specs.into_iter().enumerate().map(|(ord, (murl, enabled, _, accepted_at, updated_at, pchoices))| {
                        let c = client.clone();
                        async move {
                            match fetch_and_validate_repo_manifest(&c, &murl, updated_at).await {
                                Ok(mut repo) => {
                                    repo.enabled = enabled;
                                    repo.order = ord;
                                    repo.accepted_at = accepted_at;
                                    repo.updated_at = updated_at;
                                    if let Some(carr) = pchoices.as_array() {
                                        for item in &mut repo.plugins {
                                            if let Some(ch) = carr.iter().find(|x| x["pluginId"].as_str() == Some(&item.id)) {
                                                item.enabled = ch["enabled"].as_bool().unwrap_or(true);
                                                if let Some(o) = ch["order"].as_u64() {
                                                    item.order = o as usize;
                                                }
                                            }
                                        }
                                        repo.plugins.sort_by_key(|p| p.order);
                                    }
                                    Some(repo)
                                }
                                Err(_) => None,
                            }
                        }
                    });
                    let repos: Vec<PluginRepository> = join_all(futs).await.into_iter().flatten().collect();
                    result.plugin_repos = Some(repos);
                }
            }
            "settings" => {
                if let Some(theme) = obj["values"]["theme"].as_str() {
                    result.shared_theme = Some(theme.to_string());
                }
            }
            _ => {}
        }
    }

    Ok(result)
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
