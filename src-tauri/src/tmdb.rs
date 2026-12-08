use crate::account::{dpapi_protect_string, dpapi_unprotect_string};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const TMDB_BASE_URL: &str = "https://api.themoviedb.org/3";
const IMG_CAST_W185: &str = "https://image.tmdb.org/t/p/w185";
const IMG_LOGO_W500: &str = "https://image.tmdb.org/t/p/w500";
const CACHE_CAP: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TmdbStoredConfig {
    api_key: String,
    #[serde(default = "default_tmdb_lang")]
    language: String,
}

fn default_tmdb_lang() -> String {
    "en-US".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbPublicStatus {
    pub has_user_key: bool,
    pub has_synced_key: bool,
    pub has_built_in_key: bool,
    pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TmdbCastMember {
    pub name: String,
    pub person_id: i64,
    pub photo_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TmdbDetailEnrichment {
    pub logo_url: Option<String>,
    pub cast: Vec<TmdbCastMember>,
}

#[derive(Default)]
struct TmdbCaches {
    imdb_to_tmdb: HashMap<String, Option<i64>>,
    logo_cache: HashMap<String, Option<String>>,
    cast_cache: HashMap<String, Vec<TmdbCastMember>>,
}

static TMDB_CACHES: OnceLock<Mutex<TmdbCaches>> = OnceLock::new();

fn caches() -> &'static Mutex<TmdbCaches> {
    TMDB_CACHES.get_or_init(|| Mutex::new(TmdbCaches::default()))
}

fn user_key_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("tmdb_user.dpapi")
}

fn synced_key_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("tmdb_synced.dpapi")
}

/// Returns the build-time TMDB key embedded via `build.rs` (`QUERN_TMDB_KEY`), or empty string.
/// Never exposed to JS, state, logs, diagnostics, backups, or sync.
pub fn built_in_tmdb_key() -> &'static str {
    option_env!("QUERN_TMDB_KEY").unwrap_or("").trim()
}

/// Scrubs any raw or URL-encoded occurrence of `secret` from error messages.
pub fn scrub_secret(text: &str, secret: &str) -> String {
    let key = secret.trim();
    if key.is_empty() {
        return text.to_string();
    }
    let encoded = urlencoding::encode(key);
    let mut out = text.replace(key, "[REDACTED]");
    if encoded.as_ref() != key {
        out = out.replace(encoded.as_ref(), "[REDACTED]");
    }
    out
}

fn load_dpapi_config(path: &PathBuf) -> Option<TmdbStoredConfig> {
    let raw = fs::read_to_string(path).ok()?;
    let plain = dpapi_unprotect_string(&raw)?;
    serde_json::from_str::<TmdbStoredConfig>(&plain).ok()
}

fn save_dpapi_config(path: &PathBuf, cfg: &TmdbStoredConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
    }
    let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    let protected = dpapi_protect_string(&json)?;
    let tmp = path.with_extension("dpapi.tmp");
    fs::write(&tmp, protected).map_err(|e| format!("Failed writing TMDB config: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("Failed committing TMDB config: {e}"))?;
    Ok(())
}

pub fn save_user_tmdb_config(
    config_dir: &PathBuf,
    api_key: &str,
    language: &str,
) -> Result<(), String> {
    let trimmed_key = api_key.trim();
    let lang = if language.trim().is_empty() {
        default_tmdb_lang()
    } else {
        language.trim().to_string()
    };
    let path = user_key_path(config_dir);
    if trimmed_key.is_empty() {
        let _ = fs::remove_file(&path);
    } else {
        save_dpapi_config(
            &path,
            &TmdbStoredConfig {
                api_key: trimmed_key.to_string(),
                language: lang,
            },
        )?;
    }
    if let Ok(mut c) = caches().lock() {
        c.logo_cache.clear();
        c.cast_cache.clear();
    }
    Ok(())
}

/// Read-only application of `secrets.tmdb` pulled from the Quern account.
/// Never written back to `secrets` by Windows.
pub fn save_synced_tmdb_config(config_dir: &PathBuf, api_key: &str, language: &str) {
    let trimmed = api_key.trim();
    let path = synced_key_path(config_dir);
    if trimmed.is_empty() {
        let _ = fs::remove_file(&path);
        return;
    }
    let lang = if language.trim().is_empty() {
        default_tmdb_lang()
    } else {
        language.trim().to_string()
    };
    let _ = save_dpapi_config(
        &path,
        &TmdbStoredConfig {
            api_key: trimmed.to_string(),
            language: lang,
        },
    );
}

pub fn clear_synced_tmdb_config(config_dir: &PathBuf) {
    let _ = fs::remove_file(synced_key_path(config_dir));
}

pub fn get_public_status(config_dir: &PathBuf) -> TmdbPublicStatus {
    let user = load_dpapi_config(&user_key_path(config_dir)).filter(|c| !c.api_key.trim().is_empty());
    let synced =
        load_dpapi_config(&synced_key_path(config_dir)).filter(|c| !c.api_key.trim().is_empty());
    let language = user
        .as_ref()
        .map(|c| c.language.clone())
        .or_else(|| synced.as_ref().map(|c| c.language.clone()))
        .unwrap_or_else(default_tmdb_lang);
    TmdbPublicStatus {
        has_user_key: user.is_some(),
        has_synced_key: synced.is_some(),
        has_built_in_key: !built_in_tmdb_key().is_empty(),
        language,
    }
}

/// Effective key resolution: local user key > synced user key > built-in key.
fn resolve_effective_key_and_lang(config_dir: &PathBuf) -> Option<(String, String)> {
    if let Some(u) = load_dpapi_config(&user_key_path(config_dir)) {
        if !u.api_key.trim().is_empty() {
            return Some((u.api_key.trim().to_string(), u.language));
        }
    }
    if let Some(s) = load_dpapi_config(&synced_key_path(config_dir)) {
        if !s.api_key.trim().is_empty() {
            return Some((s.api_key.trim().to_string(), s.language));
        }
    }
    let builtin = built_in_tmdb_key();
    if !builtin.is_empty() {
        return Some((builtin.to_string(), default_tmdb_lang()));
    }
    None
}

async fn tmdb_get_json(
    client: &Client,
    path_and_query: &str,
    api_key: &str,
    language: &str,
) -> Result<Value, String> {
    let is_bearer = api_key.starts_with("eyJ") || api_key.len() > 40;
    let sep = if path_and_query.contains('?') { '&' } else { '?' };
    let url = if is_bearer {
        format!(
            "{TMDB_BASE_URL}{path_and_query}{sep}language={}",
            urlencoding::encode(language)
        )
    } else {
        format!(
            "{TMDB_BASE_URL}{path_and_query}{sep}api_key={}&language={}",
            urlencoding::encode(api_key),
            urlencoding::encode(language)
        )
    };

    let mut req = client.get(&url).header("Accept", "application/json");
    if is_bearer {
        req = req.header("Authorization", format!("Bearer {api_key}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| scrub_secret(&format!("TMDB request failed: {e}"), api_key))?;
    if !resp.status().is_success() {
        return Err(format!("TMDB HTTP {}", resp.status().as_u16()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| scrub_secret(&format!("TMDB parse error: {e}"), api_key))
}

pub async fn test_tmdb_connection(client: &Client, api_key: &str) -> Result<String, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("TMDB API key is required".to_string());
    }
    let _ = tmdb_get_json(client, "/configuration", trimmed, "en-US").await?;
    Ok("TMDB Connected Successfully".to_string())
}

async fn resolve_tmdb_id(
    client: &Client,
    media_type: &str,
    raw_id: &str,
    api_key: &str,
    language: &str,
) -> Option<i64> {
    let trimmed = raw_id.trim();
    if let Some(rest) = trimmed.strip_prefix("tmdb:") {
        if let Ok(num) = rest.split(':').next().unwrap_or("").parse::<i64>() {
            return Some(num);
        }
    }
    let imdb = trimmed.split(':').next().unwrap_or("");
    if !imdb.starts_with("tt") {
        return None;
    }
    let is_series = media_type.eq_ignore_ascii_case("series") || media_type.eq_ignore_ascii_case("tv");
    let cache_key = format!("{}_{imdb}", if is_series { "tv" } else { "movie" });
    if let Ok(c) = caches().lock() {
        if let Some(hit) = c.imdb_to_tmdb.get(&cache_key) {
            return *hit;
        }
    }

    let path = format!("/find/{}?external_source=imdb_id", urlencoding::encode(imdb));
    let val = tmdb_get_json(client, &path, api_key, language).await.ok()?;
    let primary = if is_series { "tv_results" } else { "movie_results" };
    let secondary = if is_series { "movie_results" } else { "tv_results" };
    let found = val[primary]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|o| o["id"].as_i64())
        .or_else(|| {
            val[secondary]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|o| o["id"].as_i64())
        });

    if let Ok(mut c) = caches().lock() {
        if c.imdb_to_tmdb.len() >= CACHE_CAP {
            c.imdb_to_tmdb.clear();
        }
        c.imdb_to_tmdb.insert(cache_key, found);
    }
    found
}

/// Fetches TMDB cast photos (`w185`) and transparent title logo (`w500`) for Details view.
/// Uses local user key > synced user key > built-in key. Caches capped at 200 entries.
pub async fn fetch_detail_enrichment(
    client: &Client,
    config_dir: &PathBuf,
    media_type: &str,
    raw_id: &str,
    preferred_lang: Option<&str>,
) -> TmdbDetailEnrichment {
    let Some((api_key, stored_lang)) = resolve_effective_key_and_lang(config_dir) else {
        return TmdbDetailEnrichment::default();
    };
    let lang = preferred_lang
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&stored_lang);

    let Some(tmdb_id) = resolve_tmdb_id(client, media_type, raw_id, &api_key, lang).await else {
        return TmdbDetailEnrichment::default();
    };

    let path_type =
        if media_type.eq_ignore_ascii_case("series") || media_type.eq_ignore_ascii_case("tv") {
            "tv"
        } else {
            "movie"
        };
    let cache_key = format!("{path_type}_{tmdb_id}");

    // 1. Cast credits (cached, cap 200)
    let cast = if let Some(hit) = caches()
        .lock()
        .ok()
        .and_then(|c| c.cast_cache.get(&cache_key).cloned())
    {
        hit
    } else {
        let mut parsed = Vec::new();
        if let Ok(val) = tmdb_get_json(client, &format!("/{path_type}/{tmdb_id}/credits"), &api_key, lang).await {
            if let Some(arr) = val["cast"].as_array() {
                for item in arr.iter().take(12) {
                    let Some(name) = item["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    let person_id = item["id"].as_i64().unwrap_or(0);
                    let photo_url = item["profile_path"]
                        .as_str()
                        .map(str::trim)
                        .filter(|p| p.starts_with('/'))
                        .map(|p| format!("{IMG_CAST_W185}{p}"));
                    parsed.push(TmdbCastMember {
                        name: name.to_string(),
                        person_id,
                        photo_url,
                    });
                }
            }
        }
        if let Ok(mut c) = caches().lock() {
            if c.cast_cache.len() >= CACHE_CAP {
                c.cast_cache.clear();
            }
            c.cast_cache.insert(cache_key.clone(), parsed.clone());
        }
        parsed
    };

    // 2. Transparent title logo from /images (cached, cap 200)
    let logo_url = if let Some(hit) = caches()
        .lock()
        .ok()
        .and_then(|c| c.logo_cache.get(&cache_key).cloned())
    {
        hit
    } else {
        let lang_prefix = lang.split('-').next().unwrap_or("en").to_lowercase();
        let path = format!(
            "/{path_type}/{tmdb_id}/images?include_image_language={lang_prefix},en,null"
        );
        let found = tmdb_get_json(client, &path, &api_key, lang)
            .await
            .ok()
            .and_then(|val| {
                let logos = val["logos"].as_array()?;
                let valid: Vec<&Value> = logos
                    .iter()
                    .filter(|l| {
                        l["file_path"]
                            .as_str()
                            .map(|p| p.starts_with('/'))
                            .unwrap_or(false)
                    })
                    .collect();
                let chosen = valid
                    .iter()
                    .find(|l| {
                        l["iso_639_1"]
                            .as_str()
                            .map(|s| s.eq_ignore_ascii_case(&lang_prefix))
                            .unwrap_or(false)
                    })
                    .or_else(|| {
                        valid.iter().find(|l| {
                            l["iso_639_1"]
                                .as_str()
                                .map(|s| s.eq_ignore_ascii_case("en"))
                                .unwrap_or(false)
                        })
                    })
                    .or_else(|| valid.first())?;
                chosen["file_path"]
                    .as_str()
                    .map(|p| format!("{IMG_LOGO_W500}{p}"))
            });
        if let Ok(mut c) = caches().lock() {
            if c.logo_cache.len() >= CACHE_CAP {
                c.logo_cache.clear();
            }
            c.logo_cache.insert(cache_key, found.clone());
        }
        found
    };

    TmdbDetailEnrichment { logo_url, cast }
}

#[cfg(test)]
mod tmdb_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("quern_tmdb_{name}_{}_{ts}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn build_rs_fallback_compiles_with_empty_or_present_key() {
        // option_env!("QUERN_TMDB_KEY") is always set by build.rs (empty when no secrets.env/env var)
        let _ = built_in_tmdb_key();
    }

    #[test]
    fn error_formatter_scrubs_raw_and_encoded_key() {
        let secret = "dummy_tmdb_key_abc+123/xyz";
        let raw_err = format!(
            "TMDB request failed: error sending request for url (https://api.themoviedb.org/3/movie/1?api_key={secret}&language=en-US)"
        );
        let scrubbed = scrub_secret(&raw_err, secret);
        assert!(!scrubbed.contains(secret));
        assert!(scrubbed.contains("[REDACTED]"));

        let enc = urlencoding::encode(secret);
        let enc_err = format!("failed url https://api.themoviedb.org/3/x?api_key={enc}");
        let scrubbed_enc = scrub_secret(&enc_err, secret);
        assert!(!scrubbed_enc.contains(enc.as_ref()));
        assert!(scrubbed_enc.contains("[REDACTED]"));
    }

    #[test]
    fn dpapi_round_trip_for_tmdb_user_key() {
        let dir = temp_dir("dpapi");
        let dummy_key = "dummy_user_tmdb_key_999";
        save_user_tmdb_config(&dir, dummy_key, "ar-SA").expect("save dpapi");

        // File on disk must be DPAPI-encrypted (never plaintext)
        let raw_file = fs::read_to_string(user_key_path(&dir)).expect("read file");
        assert!(raw_file.starts_with("dpapi-v1."));
        assert!(!raw_file.contains(dummy_key));

        let status = get_public_status(&dir);
        assert!(status.has_user_key);
        assert_eq!(status.language, "ar-SA");

        let resolved = resolve_effective_key_and_lang(&dir).expect("resolved");
        assert_eq!(resolved.0, dummy_key);
        assert_eq!(resolved.1, "ar-SA");

        // Clear removes file
        save_user_tmdb_config(&dir, "", "en-US").expect("clear");
        assert!(!get_public_status(&dir).has_user_key);
        let _ = fs::remove_dir_all(&dir);
    }
}
