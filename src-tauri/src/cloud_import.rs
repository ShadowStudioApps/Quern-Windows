use crate::addons::{fetch_manifest_with_client, InstalledAddon};
use crate::sync::from_stored_theme;
use crate::tmdb::scrub_secret;
use crate::{DesktopState, FavoriteItem, WatchProgressItem};
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex as AsyncMutex;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuernSyncBundle {
    #[serde(default = "default_version")]
    pub version: i32,
    #[serde(default)]
    pub addon_urls: Vec<String>,
    #[serde(default = "default_lang")]
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Always exported false and ignored on import (matches Android CloudSyncManager).
    #[serde(default)]
    pub amoled_pure_black: bool,
    #[serde(default = "default_sub_lang")]
    pub subtitle_language: String,
    #[serde(default = "default_audio_lang")]
    pub audio_language: String,
    #[serde(default = "default_nav")]
    pub navigation_style: String,
}

fn default_version() -> i32 { 1 }
fn default_lang() -> String { "SYSTEM".to_string() }
fn default_theme() -> String { "RUBY".to_string() }
fn default_sub_lang() -> String { "ARABIC".to_string() }
fn default_audio_lang() -> String { "ORIGINAL".to_string() }
fn default_nav() -> String { "SIDEBAR_LEFT".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudImportResult {
    pub state: DesktopState,
    pub addons_imported: usize,
    pub library_imported: usize,
    pub progress_imported: usize,
    pub message: String,
}

/// Exports a portable `QUERN1:` code containing ONLY enabled addon URLs and the same few
/// non-sensitive settings as Android's `CloudSyncManager.exportSyncCode()`.
/// Never includes Debrid keys, media servers, profiles, favorites, history, or TMDB keys.
pub fn export_quern1_code(state: &DesktopState) -> Result<String, String> {
    let addon_urls: Vec<String> = state
        .addons
        .iter()
        .filter(|a| a.enabled && !a.manifest_url.trim().is_empty())
        .map(|a| a.manifest_url.trim().to_string())
        .collect();
    let language = match state.language.to_ascii_lowercase().as_str() {
        "ar" | "arabic" => "ARABIC",
        "en" | "english" => "ENGLISH",
        _ => "SYSTEM",
    }
    .to_string();
    let theme = from_stored_theme(Some(&state.theme), None)
        .unwrap_or("RUBY")
        .to_string();
    let bundle = QuernSyncBundle {
        version: 1,
        addon_urls,
        language,
        theme,
        amoled_pure_black: false,
        subtitle_language: "ARABIC".to_string(),
        audio_language: "ORIGINAL".to_string(),
        navigation_style: if state.navigation_style.trim().is_empty() {
            "SIDEBAR_LEFT".to_string()
        } else {
            state.navigation_style.clone()
        },
    };
    let raw = serde_json::to_string(&bundle).map_err(|e| e.to_string())?;
    Ok(format!("QUERN1:{}", URL_SAFE_NO_PAD.encode(raw.as_bytes())))
}

/// Decodes a `QUERN1:` string (tolerating both padded and unpadded base64url from Android).
pub fn decode_quern1_code(code: &str) -> Result<QuernSyncBundle, String> {
    let trimmed = code.trim();
    let cleaned = trimmed.strip_prefix("QUERN1:").unwrap_or(trimmed).trim();
    if cleaned.is_empty() {
        return Err("Empty QUERN1 sync code.".to_string());
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(cleaned)
        .or_else(|_| URL_SAFE.decode(cleaned))
        .map_err(|_| "Invalid QUERN1 sync code encoding.".to_string())?;
    let json_str = String::from_utf8(bytes)
        .map_err(|_| "Invalid UTF-8 inside QUERN1 sync code.".to_string())?;
    let bundle: QuernSyncBundle = serde_json::from_str(&json_str)
        .map_err(|e| format!("Invalid QUERN1 bundle JSON: {e}"))?;
    Ok(bundle)
}

pub fn apply_quern1_bundle_settings(state: &mut DesktopState, bundle: &QuernSyncBundle) {
    match bundle.language.to_ascii_uppercase().as_str() {
        "ARABIC" | "AR" => state.language = "ar".to_string(),
        "ENGLISH" | "EN" => state.language = "en".to_string(),
        _ => {}
    }
    if let Some(mapped) = from_stored_theme(Some(&bundle.theme), None) {
        state.theme = mapped.to_string();
    }
    // Note: amoledPureBlack from QUERN1 is NEVER applied (Android contract).
    if matches!(
        bundle.navigation_style.as_str(),
        "SIDEBAR_LEFT" | "SIDEBAR_COLLAPSED" | "TOP_BAR"
    ) {
        state.navigation_style = bundle.navigation_style.clone();
    }
}

pub async fn import_quern1_code(
    client: &Client,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
    code: &str,
) -> Result<CloudImportResult, String> {
    let bundle = decode_quern1_code(code)?;
    let mut fetched: Vec<InstalledAddon> = Vec::new();
    for raw_url in &bundle.addon_urls {
        let url = normalize_stremio_addon_url(raw_url);
        if url.is_empty() {
            continue;
        }
        if let Ok(addon) = fetch_manifest_with_client(client, &url).await {
            fetched.push(addon);
        }
    }

    let _guard = state_lock.lock().await;
    let mut next = read_disk();
    apply_quern1_bundle_settings(&mut next, &bundle);
    let mut addons_imported = 0usize;
    for addon in fetched {
        if !next
            .addons
            .iter()
            .any(|a| a.manifest_url.eq_ignore_ascii_case(&addon.manifest_url))
        {
            next.addons.push(addon);
            addons_imported += 1;
        }
    }
    write_disk(&next)?;
    Ok(CloudImportResult {
        state: next,
        addons_imported,
        library_imported: 0,
        progress_imported: 0,
        message: format!("Synced {addons_imported} addons & settings!"),
    })
}

fn normalize_stremio_addon_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("stremio://") {
        format!("https://{rest}")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        String::new()
    }
}

#[derive(Debug, Default)]
pub struct StremioMappedData {
    pub addon_urls: Vec<String>,
    pub favorites: Vec<FavoriteItem>,
    pub progress: Vec<WatchProgressItem>,
}

/// Pure mapper matching Android `CloudSyncManager.syncFromStremio` for `libraryItem` rows.
pub fn parse_stremio_library_items(
    root: &Value,
    profile_id: &str,
    now: u64,
) -> (Vec<FavoriteItem>, Vec<WatchProgressItem>) {
    let mut favorites = Vec::new();
    let mut progress = Vec::new();
    let Some(items) = root.get("result").and_then(|v| v.as_array()) else {
        return (favorites, progress);
    };

    for el in items.iter().take(200) {
        let Some(obj) = el.as_object() else { continue };
        let removed = obj.get("removed").and_then(|v| v.as_bool()).unwrap_or(false);
        let id = obj.get("_id").and_then(|v| v.as_str()).unwrap_or("").trim();
        let name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
        let type_str = obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("movie")
            .to_ascii_lowercase();
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let media_type = match type_str.as_str() {
            "series" | "tv" | "anime" => "series",
            _ => "movie",
        };
        let poster = obj
            .get("poster")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let year = obj
            .get("year")
            .and_then(|v| v.as_str().map(ToOwned::to_owned).or_else(|| v.as_i64().map(|n| n.to_string())));

        if !removed && (type_str == "movie" || type_str == "series") {
            favorites.push(FavoriteItem {
                profile_id: profile_id.to_string(),
                content_id: id.to_string(),
                title: name.to_string(),
                media_type: media_type.to_string(),
                poster_url: poster.clone(),
                backdrop_url: None,
                year,
                rating: None,
                updated_at: now,
            });
        }

        if let Some(state_obj) = obj.get("state").and_then(|v| v.as_object()) {
            let offset = state_obj.get("timeOffset").and_then(|v| v.as_u64()).unwrap_or(0);
            let dur = state_obj.get("duration").and_then(|v| v.as_u64()).unwrap_or(0);
            let video_id = state_obj
                .get("video_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if offset > 10_000 && dur > 30_000 && (offset as f64) < (dur as f64) * 0.96 {
                let episode_label = video_id.and_then(|vid| {
                    if !vid.contains(':') {
                        return None;
                    }
                    let parts: Vec<&str> = vid.split(':').collect();
                    if parts.len() >= 3 {
                        Some(format!("S{} E{}", parts[1], parts[2]))
                    } else {
                        None
                    }
                });
                progress.push(WatchProgressItem {
                    profile_id: profile_id.to_string(),
                    content_id: video_id.unwrap_or(id).to_string(),
                    title: name.to_string(),
                    media_type: media_type.to_string(),
                    poster_url: poster,
                    backdrop_url: None,
                    position_ms: offset,
                    duration_ms: dur,
                    episode_id: video_id.map(ToOwned::to_owned),
                    episode_label,
                    updated_at: now,
                });
            }
        }
    }
    (favorites, progress)
}

pub fn parse_stremio_addon_urls(root: &Value) -> Vec<String> {
    let mut urls = Vec::new();
    let Some(arr) = root
        .get("result")
        .and_then(|r| r.get("addons"))
        .and_then(|a| a.as_array())
    else {
        return urls;
    };
    for el in arr {
        if let Some(raw) = el.get("transportUrl").and_then(|v| v.as_str()) {
            let norm = normalize_stremio_addon_url(raw);
            if !norm.is_empty() && !urls.iter().any(|u: &String| u.eq_ignore_ascii_case(&norm)) {
                urls.push(norm);
            }
        }
    }
    urls
}

/// Imports addons, library and watch progress from a user-entered Stremio account (email+password OR authKey).
/// Credentials are NEVER persisted to disk or logged.
pub async fn import_from_stremio_at(
    api_base: &str,
    client: &Client,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
    email: &str,
    password: &str,
    provided_auth_key: &str,
) -> Result<CloudImportResult, String> {
    let clean_email = email.trim();
    let mut auth_key = provided_auth_key.trim().to_string();

    if !clean_email.is_empty() && !password.is_empty() {
        let resp = client
            .post(format!("{api_base}/api/login"))
            .header("Content-Type", "application/json")
            .json(&json!({
                "type": "Login",
                "email": clean_email,
                "password": password,
            }))
            .send()
            .await
            .map_err(|e| scrub_secret(&format!("Stremio network error: {e}"), password))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let root: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let err_msg = root
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str());
        if !status.is_success() || err_msg.is_some() {
            return Err(scrub_secret(
                err_msg.unwrap_or(&format!("Stremio login failed (HTTP {})", status.as_u16())),
                password,
            ));
        }
        auth_key = root
            .get("result")
            .and_then(|r| r.get("authKey"))
            .and_then(|k| k.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if auth_key.is_empty() {
            return Err("Stremio did not return an authKey.".to_string());
        }
    }

    if auth_key.is_empty() {
        return Err("Enter your Stremio Email & Password (or Stremio AuthKey).".to_string());
    }

    // 1. Addons
    let mut fetched_addons: Vec<InstalledAddon> = Vec::new();
    if let Ok(resp) = client
        .post(format!("{api_base}/api/addonCollectionGet"))
        .header("Content-Type", "application/json")
        .json(&json!({
            "type": "AddonCollectionGet",
            "authKey": auth_key,
            "update": true,
        }))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(root) = resp.json::<Value>().await {
                for url in parse_stremio_addon_urls(&root) {
                    if let Ok(addon) = fetch_manifest_with_client(client, &url).await {
                        fetched_addons.push(addon);
                    }
                }
            }
        }
    }

    // 2. Library & progress
    let active_profile_id = {
        let _g = state_lock.lock().await;
        read_disk().active_profile_id
    };
    let now = now_ms();
    let mut parsed_favs = Vec::new();
    let mut parsed_prog = Vec::new();
    if let Ok(resp) = client
        .post(format!("{api_base}/api/datastoreGet"))
        .header("Content-Type", "application/json")
        .json(&json!({
            "type": "DatastoreGet",
            "authKey": auth_key,
            "collection": "libraryItem",
            "all": true,
        }))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(root) = resp.json::<Value>().await {
                let (f, p) = parse_stremio_library_items(&root, &active_profile_id, now);
                parsed_favs = f;
                parsed_prog = p;
            }
        }
    }

    let _guard = state_lock.lock().await;
    let mut next = read_disk();
    let mut addons_imported = 0usize;
    for addon in fetched_addons {
        if !next
            .addons
            .iter()
            .any(|a| a.manifest_url.eq_ignore_ascii_case(&addon.manifest_url))
        {
            next.addons.push(addon);
            addons_imported += 1;
        }
    }

    let mut library_imported = 0usize;
    for fav in parsed_favs {
        if !next
            .favorites
            .iter()
            .any(|f| f.profile_id == fav.profile_id && f.content_id == fav.content_id)
        {
            next.favorites.push(fav);
            library_imported += 1;
        }
    }

    let mut progress_imported = 0usize;
    for prog in parsed_prog {
        if let Some(existing) = next
            .progress
            .iter_mut()
            .find(|p| p.profile_id == prog.profile_id && p.content_id == prog.content_id)
        {
            if prog.updated_at >= existing.updated_at {
                *existing = prog;
                progress_imported += 1;
            }
        } else {
            next.progress.push(prog);
            progress_imported += 1;
        }
    }

    write_disk(&next)?;
    Ok(CloudImportResult {
        state: next,
        addons_imported,
        library_imported,
        progress_imported,
        message: format!(
            "Stremio Synced! {addons_imported} addons • {library_imported} library items • {progress_imported} progress items."
        ),
    })
}

pub async fn import_from_stremio(
    client: &Client,
    state_lock: &AsyncMutex<()>,
    read_disk: impl Fn() -> DesktopState,
    write_disk: impl Fn(&DesktopState) -> Result<(), String>,
    email: &str,
    password: &str,
    provided_auth_key: &str,
) -> Result<CloudImportResult, String> {
    import_from_stremio_at(
        "https://api.strem.io",
        client,
        state_lock,
        read_disk,
        write_disk,
        email,
        password,
        provided_auth_key,
    )
    .await
}

#[cfg(test)]
mod cloud_import_tests {
    use super::*;

    #[test]
    fn quern1_round_trip_and_android_116_theme_conversion() {
        let mut state = DesktopState::default();
        state.language = "ar".to_string();
        state.theme = "AMETHYST".to_string();
        state.amoled_pure_black = true;
        state.navigation_style = "TOP_BAR".to_string();
        state.addons.push(InstalledAddon {
            id: "demo".to_string(),
            name: "Demo".to_string(),
            version: "1.0.0".to_string(),
            description: String::new(),
            manifest_url: "https://example.com/manifest.json".to_string(),
            base_url: "https://example.com".to_string(),
            logo: None,
            enabled: true,
            priority: 0,
            types: Vec::new(),
            catalogs: Vec::new(),
            supports_meta: false,
            supports_stream: false,
            supports_subtitles: false,
            unresolved: false,
        });
        state.favorites.push(crate::FavoriteItem {
            profile_id: "main".to_string(),
            content_id: "tt0000001".to_string(),
            title: "Private Fav".to_string(),
            media_type: "movie".to_string(),
            poster_url: None,
            backdrop_url: None,
            year: None,
            rating: None,
            updated_at: 1000,
        });

        let code = export_quern1_code(&state).unwrap();
        assert!(code.starts_with("QUERN1:"));
        let decoded = decode_quern1_code(&code).unwrap();
        assert_eq!(decoded.addon_urls, vec!["https://example.com/manifest.json"]);
        assert_eq!(decoded.language, "ARABIC");
        assert_eq!(decoded.theme, "AMETHYST");
        assert!(!decoded.amoled_pure_black, "AMOLED must never export true");
        assert_eq!(decoded.navigation_style, "TOP_BAR");
        // Verify nothing private leaked into the encoded JSON
        let raw_b64 = code.strip_prefix("QUERN1:").unwrap();
        let raw_json = String::from_utf8(URL_SAFE_NO_PAD.decode(raw_b64).unwrap()).unwrap();
        assert!(!raw_json.contains("Private Fav"));
        assert!(!raw_json.contains("tt0000001"));
        assert!(!raw_json.contains("profiles"));
        assert!(!raw_json.contains("debrid"));
        assert!(!raw_json.contains("servers"));

        // Android retired theme name inside QUERN1 converts via 1.16 rules, and amoledPureBlack is ignored!
        let legacy_bundle = QuernSyncBundle {
            version: 1,
            addon_urls: Vec::new(),
            language: "ENGLISH".to_string(),
            theme: "GLOSSY_BLACK".to_string(),
            amoled_pure_black: true,
            subtitle_language: "ARABIC".to_string(),
            audio_language: "ORIGINAL".to_string(),
            navigation_style: "SIDEBAR_LEFT".to_string(),
        };
        let mut target = DesktopState::default();
        target.amoled_pure_black = false;
        apply_quern1_bundle_settings(&mut target, &legacy_bundle);
        assert_eq!(target.language, "en");
        assert_eq!(target.theme, "RUBY");
        assert!(!target.amoled_pure_black, "QUERN1 must never enable AMOLED");
    }

    #[test]
    fn stremio_library_and_addons_mapping_matches_android() {
        let addon_root = json!({
            "result": {
                "addons": [
                    { "transportUrl": "https://example.com/a/manifest.json" },
                    { "transportUrl": "stremio://example.com/b/manifest.json" },
                    { "transportUrl": "ftp://ignored.invalid/manifest.json" }
                ]
            }
        });
        let urls = parse_stremio_addon_urls(&addon_root);
        assert_eq!(
            urls,
            vec![
                "https://example.com/a/manifest.json",
                "https://example.com/b/manifest.json"
            ]
        );

        let lib_root = json!({
            "result": [
                {
                    "_id": "tt0000001",
                    "name": "Demo Movie",
                    "type": "movie",
                    "poster": "https://example.com/p.jpg",
                    "year": "2024",
                    "removed": false,
                    "state": { "timeOffset": 20000, "duration": 100000 }
                },
                {
                    "_id": "tt0000002",
                    "name": "Demo Show",
                    "type": "series",
                    "removed": false,
                    "state": { "video_id": "tt0000002:2:5", "timeOffset": 30000, "duration": 100000 }
                },
                {
                    "_id": "tt0000003",
                    "name": "Removed Item",
                    "type": "movie",
                    "removed": true,
                    "state": { "timeOffset": 99000, "duration": 100000 }
                }
            ]
        });
        let (favs, prog) = parse_stremio_library_items(&lib_root, "main", 5000);
        assert_eq!(favs.len(), 2);
        assert_eq!(favs[0].content_id, "tt0000001");
        assert_eq!(favs[1].content_id, "tt0000002");
        assert_eq!(prog.len(), 2);
        assert_eq!(prog[1].content_id, "tt0000002:2:5");
        assert_eq!(prog[1].episode_label.as_deref(), Some("S2 E5"));
    }
}
