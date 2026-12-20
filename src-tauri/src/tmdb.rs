use crate::account::{dpapi_protect_string, dpapi_unprotect_string};
use crate::addons::{CatalogRow, MediaItem};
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
const IMG_POSTER_W500: &str = "https://image.tmdb.org/t/p/w500";
const IMG_BACKDROP_W1280: &str = "https://image.tmdb.org/t/p/w1280";
const CACHE_CAP: usize = 200;

pub struct TmdbHomeRowSpec {
    pub key: &'static str,
    pub title: &'static str,
    pub path: &'static str,
    pub media_type: &'static str,
}

pub const TMDB_HOME_ROW_SPECS: &[TmdbHomeRowSpec] = &[
    TmdbHomeRowSpec {
        key: "tmdb_trending_movies",
        title: "Trending Movies",
        path: "/trending/movie/week",
        media_type: "movie",
    },
    TmdbHomeRowSpec {
        key: "tmdb_trending_tv",
        title: "Trending Series",
        path: "/trending/tv/week",
        media_type: "series",
    },
    TmdbHomeRowSpec {
        key: "tmdb_top_movies",
        title: "Top Rated Movies",
        path: "/movie/top_rated",
        media_type: "movie",
    },
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSourceOption {
    pub id: String,
    pub label: String,
    pub image: Option<String>,
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbPersonTitlesResult {
    pub name: String,
    pub items: Vec<MediaItem>,
}

#[derive(Default)]
struct TmdbCaches {
    imdb_to_tmdb: HashMap<String, Option<i64>>,
    logo_cache: HashMap<String, Option<String>>,
    cast_cache: HashMap<String, Vec<TmdbCastMember>>,
    recommendations_cache: HashMap<String, Vec<MediaItem>>,
    trailer_cache: HashMap<String, Option<String>>,
}

const MORE_LIKE_THIS_MIN_RECS: usize = 6;
const MORE_LIKE_THIS_LIMIT: usize = 20;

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

/// Returns ONLY the user-configured (or account-synced) TMDB key and language, never the built-in key.
pub fn load_user_tmdb_config(config_dir: &PathBuf) -> Option<(String, String)> {
    let cfg = load_dpapi_config(&user_key_path(config_dir))
        .or_else(|| load_dpapi_config(&synced_key_path(config_dir)))?;
    if cfg.api_key.trim().is_empty() {
        None
    } else {
        Some((cfg.api_key, cfg.language))
    }
}

pub fn clear_user_tmdb_config(config_dir: &PathBuf) {
    let _ = fs::remove_file(user_key_path(config_dir));
    if let Ok(mut c) = caches().lock() {
        c.logo_cache.clear();
        c.cast_cache.clear();
    }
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

/// Resolves ONLY a user-supplied (local or synced) TMDB key — NEVER the built-in key.
/// Used for TMDB Home rows (matching Android: built-in key never adds Home rows).
fn resolve_user_only_key_and_lang(config_dir: &PathBuf) -> Option<(String, String)> {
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
    None
}

/// Returns the TMDB Home row keys iff a user-configured TMDB key exists (never for built-in key).
pub fn planned_home_row_keys(config_dir: &PathBuf) -> Vec<String> {
    if resolve_user_only_key_and_lang(config_dir).is_none() {
        return Vec::new();
    }
    TMDB_HOME_ROW_SPECS
        .iter()
        .map(|s| s.key.to_string())
        .collect()
}

fn parse_tmdb_media_item(obj: &Value, media_type: &str) -> Option<MediaItem> {
    let id_num = obj["id"].as_i64()?;
    let title = obj["title"]
        .as_str()
        .or_else(|| obj["name"].as_str())?
        .trim()
        .to_string();
    if title.is_empty() {
        return None;
    }
    let poster_url = obj["poster_path"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with('/'))
        .map(|p| format!("{IMG_POSTER_W500}{p}"));
    let backdrop_url = obj["backdrop_path"]
        .as_str()
        .map(str::trim)
        .filter(|s| s.starts_with('/'))
        .map(|p| format!("{IMG_BACKDROP_W1280}{p}"))
        .or_else(|| poster_url.clone());
    let date = obj["release_date"]
        .as_str()
        .or_else(|| obj["first_air_date"].as_str());
    let year = date.and_then(|d| d.get(0..4)).map(|s| s.to_string());
    let rating = obj["vote_average"]
        .as_f64()
        .filter(|v| *v > 0.0)
        .map(|v| format!("{v:.1}"));
    let description = obj["overview"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    Some(MediaItem {
        id: format!("tmdb:{media_type}:{id_num}"),
        media_type: media_type.to_string(),
        title,
        poster_url,
        backdrop_url,
        logo_url: None,
        year,
        rating,
        description,
        genres: Vec::new(),
        imdb_id: None,
        raw_type: None,
    })
}

pub fn has_effective_key(config_dir: &PathBuf) -> bool {
    resolve_effective_key_and_lang(config_dir).is_some()
}

/// Instant multi-search against TMDB (uses effective key: user > synced > built-in, Rust-only).
pub async fn search_tmdb_multi(
    client: &Client,
    config_dir: &PathBuf,
    query: &str,
) -> Result<Vec<MediaItem>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let Some((api_key, language)) = resolve_effective_key_and_lang(config_dir) else {
        return Ok(Vec::new());
    };
    let path = format!(
        "/search/multi?query={}&include_adult=false&page=1",
        urlencoding::encode(q)
    );
    let json = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        tmdb_get_json(client, &path, &api_key, &language),
    )
    .await
    .map_err(|_| "TMDB search timeout".to_string())??;
    let items: Vec<MediaItem> = json["results"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    let mt = v["media_type"].as_str()?;
                    let mapped = match mt {
                        "movie" => "movie",
                        "tv" => "series",
                        _ => return None,
                    };
                    parse_tmdb_media_item(v, mapped)
                })
                .take(16)
                .collect()
        })
        .unwrap_or_default();
    Ok(items)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbDiscoverPageResult {
    pub items: Vec<MediaItem>,
    pub raw_count: usize,
    pub last_page: bool,
}

struct DiscoverCacheEntry {
    expires_at: std::time::Instant,
    result: TmdbDiscoverPageResult,
}

static DISCOVER_CACHE: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, DiscoverCacheEntry>>,
> = std::sync::OnceLock::new();

fn discover_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, DiscoverCacheEntry>> {
    DISCOVER_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Fetches a `/discover/movie` or `/discover/tv` page with `with_original_language`,
/// optional genre IDs, optional inclusive year range, and a 30-minute in-memory cache.
pub async fn fetch_discover_page(
    client: &Client,
    config_dir: &PathBuf,
    raw_type: &str,
    original_language: &str,
    genre_ids: &[i32],
    year_from: Option<i32>,
    year_to: Option<i32>,
    page: u32,
) -> Result<TmdbDiscoverPageResult, String> {
    let lang_code = original_language.trim().to_ascii_lowercase();
    if lang_code.is_empty() || page == 0 || page > 500 {
        return Err("Invalid TMDB discover parameters".to_string());
    }
    let (api_key, ui_lang) =
        resolve_effective_key_and_lang(config_dir).ok_or_else(|| "TMDB key not configured".to_string())?;
    let is_movie = raw_type.eq_ignore_ascii_case("movie");
    let mut path = format!(
        "{}?with_original_language={}&sort_by=popularity.desc&page={page}",
        if is_movie { "/discover/movie" } else { "/discover/tv" },
        urlencoding::encode(&lang_code),
    );
    if !genre_ids.is_empty() {
        let g = genre_ids
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        path.push_str(&format!("&with_genres={g}"));
    }
    let date_field = if is_movie {
        "primary_release_date"
    } else {
        "first_air_date"
    };
    if let Some(y_from) = year_from {
        path.push_str(&format!("&{date_field}.gte={y_from}-01-01"));
    }
    if let Some(y_to) = year_to {
        path.push_str(&format!("&{date_field}.lte={y_to}-12-31"));
    }

    let cache_key = format!("{ui_lang}:{path}");
    if let Ok(guard) = discover_cache().lock() {
        if let Some(entry) = guard.get(&cache_key) {
            if entry.expires_at > std::time::Instant::now() {
                return Ok(entry.result.clone());
            }
        }
    }

    let json = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        tmdb_get_json(client, &path, &api_key, &ui_lang),
    )
    .await
    .map_err(|_| "TMDB discover timeout".to_string())??;

    let rows = json["results"]
        .as_array()
        .ok_or_else(|| "Invalid TMDB discover response".to_string())?;
    let raw_count = rows.len();
    let kind = if is_movie { "movie" } else { "series" };
    let items: Vec<MediaItem> = rows
        .iter()
        .filter_map(|v| parse_tmdb_media_item(v, kind))
        .collect();
    let total_pages = json["total_pages"].as_u64().unwrap_or(500).min(500) as u32;
    let result = TmdbDiscoverPageResult {
        items,
        raw_count,
        last_page: page >= total_pages || raw_count == 0,
    };
    if let Ok(mut guard) = discover_cache().lock() {
        if guard.len() >= 120 {
            guard.clear();
        }
        guard.insert(
            cache_key,
            DiscoverCacheEntry {
                expires_at: std::time::Instant::now() + std::time::Duration::from_secs(30 * 60),
                result: result.clone(),
            },
        );
    }
    Ok(result)
}

/// Fetches a single TMDB Home row by key. Uses ONLY a user-configured TMDB key.
pub async fn fetch_home_row(
    client: &Client,
    config_dir: &PathBuf,
    key: &str,
) -> Option<CatalogRow> {
    let spec = TMDB_HOME_ROW_SPECS.iter().find(|s| s.key == key)?;
    let (api_key, language) = resolve_user_only_key_and_lang(config_dir)?;
    let json = tmdb_get_json(client, spec.path, &api_key, &language)
        .await
        .ok()?;
    let items: Vec<MediaItem> = json["results"]
        .as_array()?
        .iter()
        .take(24)
        .filter_map(|v| parse_tmdb_media_item(v, spec.media_type))
        .collect();
    if items.is_empty() {
        return None;
    }
    Some(CatalogRow {
        row_id: spec.key.to_string(),
        title: spec.title.to_string(),
        addon_name: "TMDB".to_string(),
        media_type: spec.media_type.to_string(),
        items,
    })
}

/// B3: Fetches items for a TMDB Discover or List collection folder ONLY when the folder opens.
/// Uses the same TMDB key resolution as Android `TmdbClient.collectionTitles` (`getConfig()`).
pub async fn fetch_collection_folder_items(
    client: &Client,
    config_dir: &PathBuf,
    source: &str,
    source_id: &str,
    discover_by: &str,
    media_type: &str,
    sort: &str,
) -> Vec<MediaItem> {
    let Some((api_key, language)) = resolve_effective_key_and_lang(config_dir) else {
        return Vec::new();
    };
    let Ok(id_num) = source_id.trim().parse::<i64>() else {
        return Vec::new();
    };
    if id_num <= 0 {
        return Vec::new();
    }

    match source.trim().to_ascii_uppercase().as_str() {
        "LIST" => {
            let Ok(json) =
                tmdb_get_json(client, &format!("/list/{id_num}"), &api_key, &language).await
            else {
                return Vec::new();
            };
            json["items"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            let mt = match v["media_type"].as_str() {
                                Some("tv") => "series",
                                Some("movie") | None => "movie",
                                _ => return None,
                            };
                            parse_tmdb_media_item(v, mt)
                        })
                        .collect()
                })
                .unwrap_or_default()
        }
        "DISCOVER" => {
            let is_series = media_type.eq_ignore_ascii_case("series")
                || media_type.eq_ignore_ascii_case("tv");
            let tmdb_media = if is_series { "tv" } else { "movie" };
            let out_type = if is_series { "series" } else { "movie" };
            let param = match discover_by.trim().to_ascii_uppercase().as_str() {
                "NETWORK" => "with_networks",
                "COMPANY" => "with_companies",
                "KEYWORD" => "with_keywords",
                _ => "with_genres",
            };
            let sort_param = match sort.trim().to_ascii_uppercase().as_str() {
                "NEWEST" => {
                    if is_series {
                        "first_air_date.desc"
                    } else {
                        "primary_release_date.desc"
                    }
                }
                "TOP_RATED" => "vote_average.desc",
                _ => "popularity.desc",
            };
            let path = format!(
                "/discover/{tmdb_media}?{param}={id_num}&sort_by={sort_param}&include_adult=false"
            );
            let Ok(json) = tmdb_get_json(client, &path, &api_key, &language).await else {
                return Vec::new();
            };
            json["results"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| parse_tmdb_media_item(v, out_type))
                        .collect()
                })
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// Fetches TMDB Discover options (genres, companies, keywords, networks) for Collections editor.
pub async fn fetch_collection_discover_options(
    client: &Client,
    config_dir: &PathBuf,
    discover_by: &str,
    media_type: &str,
    query: &str,
) -> Vec<CollectionSourceOption> {
    let Some((api_key, language)) = resolve_effective_key_and_lang(config_dir) else {
        return Vec::new();
    };
    let is_series =
        media_type.eq_ignore_ascii_case("series") || media_type.eq_ignore_ascii_case("tv");
    let tmdb_media = if is_series { "tv" } else { "movie" };
    let q = query.trim();
    let encoded = urlencoding::encode(q);

    let entries: Vec<Value> = match discover_by.trim().to_ascii_uppercase().as_str() {
        "GENRE" => tmdb_get_json(client, &format!("/genre/{tmdb_media}/list"), &api_key, &language)
            .await
            .ok()
            .and_then(|v| v["genres"].as_array().cloned())
            .unwrap_or_default(),
        "COMPANY" => {
            if q.is_empty() {
                return Vec::new();
            }
            tmdb_get_json(
                client,
                &format!("/search/company?query={encoded}"),
                &api_key,
                &language,
            )
            .await
            .ok()
            .and_then(|v| v["results"].as_array().cloned())
            .unwrap_or_default()
        }
        "KEYWORD" => {
            if q.is_empty() {
                return Vec::new();
            }
            tmdb_get_json(
                client,
                &format!("/search/keyword?query={encoded}"),
                &api_key,
                &language,
            )
            .await
            .ok()
            .and_then(|v| v["results"].as_array().cloned())
            .unwrap_or_default()
        }
        "NETWORK" => {
            if q.is_empty() {
                return Vec::new();
            }
            let shows = tmdb_get_json(
                client,
                &format!("/search/tv?query={encoded}&include_adult=false"),
                &api_key,
                &language,
            )
            .await
            .ok()
            .and_then(|v| v["results"].as_array().cloned())
            .unwrap_or_default();
            let mut nets = Vec::new();
            for show in shows.into_iter().take(4) {
                if let Some(sid) = show["id"].as_i64() {
                    if let Ok(tv) =
                        tmdb_get_json(client, &format!("/tv/{sid}"), &api_key, &language).await
                    {
                        if let Some(arr) = tv["networks"].as_array() {
                            nets.extend(arr.iter().cloned());
                        }
                    }
                }
            }
            nets
        }
        _ => Vec::new(),
    };

    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    let is_genre = discover_by.trim().eq_ignore_ascii_case("GENRE");
    for e in entries {
        let Some(id) = e["id"].as_i64() else { continue };
        let Some(name) = e["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if is_genre && !q.is_empty() && !name.to_ascii_lowercase().contains(&q.to_ascii_lowercase()) {
            continue;
        }
        let id_str = id.to_string();
        if !seen.insert(id_str.clone()) {
            continue;
        }
        let image = e["logo_path"]
            .as_str()
            .map(str::trim)
            .filter(|s| s.starts_with('/'))
            .map(|p| format!("{IMG_POSTER_W500}{p}"));
        out.push(CollectionSourceOption {
            id: id_str,
            label: name.to_string(),
            image,
        });
        if out.len() >= 30 {
            break;
        }
    }
    out
}

/// Merges TMDB `/recommendations` and `/similar` matching Android `TmdbClient.mergeRecommendationsAndSimilar`.
pub fn merge_recommendations_and_similar(
    recommendations: Vec<MediaItem>,
    similar: Vec<MediaItem>,
    exclude_tmdb_id: Option<i64>,
    exclude_item_id: Option<&str>,
    limit: usize,
) -> Vec<MediaItem> {
    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_tmdb = std::collections::HashSet::new();
    let mut out = Vec::new();
    let excl_tmdb_str = exclude_tmdb_id.map(|id| id.to_string());

    for cand in recommendations.into_iter().chain(similar.into_iter()) {
        if out.len() >= limit {
            break;
        }
        if let Some(ex) = exclude_item_id.map(str::trim).filter(|s| !s.is_empty()) {
            if cand.id == ex {
                continue;
            }
        }
        if let Some(ref tid) = excl_tmdb_str {
            if cand.id.ends_with(&format!(":{tid}")) {
                continue;
            }
        }
        let key = format!("{}_{}", cand.media_type, cand.id);
        if !seen_ids.insert(key) {
            continue;
        }
        if let Some(last) = cand.id.rsplit(':').next() {
            if cand.id.starts_with("tmdb:") && !seen_tmdb.insert(last.to_string()) {
                continue;
            }
        }
        out.push(cand);
    }
    out
}

/// Fetches TMDB recommendations for Details ("More like this"), falling back to `/similar`
/// when `/recommendations` returns fewer than 6 unique items. Excludes self, caps at 20.
pub async fn fetch_recommendations(
    client: &Client,
    config_dir: &PathBuf,
    media_type: &str,
    raw_id: &str,
    preferred_lang: Option<&str>,
) -> Vec<MediaItem> {
    let Some((api_key, stored_lang)) = resolve_effective_key_and_lang(config_dir) else {
        return Vec::new();
    };
    let lang = preferred_lang
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&stored_lang);
    let is_series =
        media_type.eq_ignore_ascii_case("series") || media_type.eq_ignore_ascii_case("tv");
    let path_type = if is_series { "tv" } else { "movie" };
    let out_type = if is_series { "series" } else { "movie" };

    let primary_key = format!("{lang}_{out_type}_{raw_id}");
    if let Some(hit) = caches()
        .lock()
        .ok()
        .and_then(|c| c.recommendations_cache.get(&primary_key).cloned())
    {
        return hit;
    }

    let Some(tmdb_id) = resolve_tmdb_id(client, media_type, raw_id, &api_key, lang).await else {
        return Vec::new();
    };
    let tmdb_key = format!("{lang}_{out_type}_{tmdb_id}");
    if let Some(hit) = caches()
        .lock()
        .ok()
        .and_then(|c| c.recommendations_cache.get(&tmdb_key).cloned())
    {
        return hit;
    }

    let recs: Vec<MediaItem> = tmdb_get_json(
        client,
        &format!("/{path_type}/{tmdb_id}/recommendations"),
        &api_key,
        lang,
    )
    .await
    .ok()
    .and_then(|v| v["results"].as_array().cloned())
    .map(|arr| {
        arr.iter()
            .filter_map(|o| parse_tmdb_media_item(o, out_type))
            .collect()
    })
    .unwrap_or_default();

    let initial = merge_recommendations_and_similar(
        recs.clone(),
        Vec::new(),
        Some(tmdb_id),
        Some(raw_id),
        MORE_LIKE_THIS_LIMIT,
    );
    let final_list = if initial.len() < MORE_LIKE_THIS_MIN_RECS {
        let similar: Vec<MediaItem> = tmdb_get_json(
            client,
            &format!("/{path_type}/{tmdb_id}/similar"),
            &api_key,
            lang,
        )
        .await
        .ok()
        .and_then(|v| v["results"].as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|o| parse_tmdb_media_item(o, out_type))
                .collect()
        })
        .unwrap_or_default();
        merge_recommendations_and_similar(
            recs,
            similar,
            Some(tmdb_id),
            Some(raw_id),
            MORE_LIKE_THIS_LIMIT,
        )
    } else {
        initial
    };

    if let Ok(mut c) = caches().lock() {
        if c.recommendations_cache.len() >= CACHE_CAP {
            c.recommendations_cache.clear();
        }
        c.recommendations_cache.insert(tmdb_key, final_list.clone());
        c.recommendations_cache.insert(primary_key, final_list.clone());
    }
    final_list
}

fn parse_titled_credit_entry(entry: &Value) -> Option<(String, MediaItem)> {
    let mt = entry["media_type"].as_str()?;
    let (out_type, date_field) = match mt {
        "movie" => ("movie", "release_date"),
        "tv" => ("series", "first_air_date"),
        _ => return None,
    };
    let item = parse_tmdb_media_item(entry, out_type)?;
    let date = entry[date_field].as_str().unwrap_or("").to_string();
    Some((date, item))
}

/// Pure helper matching Android `TmdbClient.personTitles`:
/// - `person_id` match wins over exact/case-insensitive name match.
/// - `known_for` titles come first, then combined credits (`cast` + `crew`) sorted by date descending.
/// - Deduplicates by `item.id`.
pub fn assemble_person_titles(
    search_results: &[Value],
    combined_credits: Option<&Value>,
    requested_name: &str,
    requested_person_id: Option<i64>,
) -> Option<TmdbPersonTitlesResult> {
    let matched_person = if let Some(pid) = requested_person_id.filter(|&id| id > 0) {
        search_results.iter().find(|p| p["id"].as_i64() == Some(pid))
    } else {
        search_results
            .iter()
            .find(|p| {
                p["name"]
                    .as_str()
                    .map(|n| n.eq_ignore_ascii_case(requested_name.trim()))
                    .unwrap_or(false)
            })
            .or_else(|| search_results.first())
    };

    let known_for: Vec<MediaItem> = matched_person
        .and_then(|p| p["known_for"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| parse_titled_credit_entry(e).map(|(_, it)| it))
                .collect()
        })
        .unwrap_or_default();

    let mut dated_others: Vec<(String, MediaItem)> = Vec::new();
    if let Some(credits) = combined_credits {
        if let Some(cast) = credits["cast"].as_array() {
            for e in cast {
                if let Some(pair) = parse_titled_credit_entry(e) {
                    dated_others.push(pair);
                }
            }
        }
        if let Some(crew) = credits["crew"].as_array() {
            for e in crew {
                if let Some(pair) = parse_titled_credit_entry(e) {
                    dated_others.push(pair);
                }
            }
        }
    }
    dated_others.sort_by(|a, b| b.0.cmp(&a.0));

    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::new();
    for it in known_for
        .into_iter()
        .chain(dated_others.into_iter().map(|(_, it)| it))
    {
        if seen.insert(it.id.clone()) {
            items.push(it);
        }
    }
    if items.is_empty() {
        return None;
    }
    let display_name = matched_person
        .and_then(|p| p["name"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(requested_name.trim())
        .to_string();
    Some(TmdbPersonTitlesResult {
        name: display_name,
        items,
    })
}

pub async fn fetch_person_titles(
    client: &Client,
    config_dir: &PathBuf,
    name: &str,
    person_id: Option<i64>,
) -> Option<TmdbPersonTitlesResult> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return None;
    }
    let (api_key, language) = resolve_effective_key_and_lang(config_dir)?;
    let encoded = urlencoding::encode(clean_name);
    let search_json = tmdb_get_json(
        client,
        &format!("/search/person?query={encoded}&include_adult=false"),
        &api_key,
        &language,
    )
    .await
    .ok();
    let search_results: Vec<Value> = search_json
        .as_ref()
        .and_then(|v| v["results"].as_array().cloned())
        .unwrap_or_default();

    let resolved_id = person_id.filter(|&id| id > 0).or_else(|| {
        search_results
            .iter()
            .find(|p| {
                p["name"]
                    .as_str()
                    .map(|n| n.eq_ignore_ascii_case(clean_name))
                    .unwrap_or(false)
            })
            .or_else(|| search_results.first())
            .and_then(|p| p["id"].as_i64())
    })?;

    let credits = tmdb_get_json(
        client,
        &format!("/person/{resolved_id}/combined_credits"),
        &api_key,
        &language,
    )
    .await
    .ok();

    assemble_person_titles(&search_results, credits.as_ref(), clean_name, Some(resolved_id))
}

/// Pure selector for TMDB `/videos`: prefers official YouTube Trailer > Trailer > Teaser > any YouTube video.
pub fn pick_best_tmdb_trailer_url(videos_json: &Value) -> Option<String> {
    let arr = videos_json["results"].as_array()?;
    let mut best: Option<(u8, String)> = None;
    for v in arr {
        let site = v["site"].as_str().unwrap_or("");
        if !site.eq_ignore_ascii_case("YouTube") {
            continue;
        }
        let key = v["key"].as_str().map(str::trim).unwrap_or("");
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            continue;
        }
        let vtype = v["type"].as_str().unwrap_or("").to_ascii_lowercase();
        let official = v["official"].as_bool().unwrap_or(false);
        let rank = match (vtype.as_str(), official) {
            ("trailer", true) => 4,
            ("trailer", false) => 3,
            ("teaser", true) => 2,
            ("teaser", false) => 1,
            _ => 0,
        };
        let url = format!("https://www.youtube.com/watch?v={key}");
        if best.as_ref().map(|(r, _)| rank > *r).unwrap_or(true) {
            best = Some((rank, url));
        }
    }
    best.map(|(_, u)| u)
}

pub async fn fetch_trailer_url(
    client: &Client,
    config_dir: &PathBuf,
    media_type: &str,
    raw_id: &str,
) -> Option<String> {
    let (api_key, language) = resolve_effective_key_and_lang(config_dir)?;
    let is_series =
        media_type.eq_ignore_ascii_case("series") || media_type.eq_ignore_ascii_case("tv");
    let path_type = if is_series { "tv" } else { "movie" };
    let key = format!("{path_type}_{raw_id}");
    if let Some(hit) = caches()
        .lock()
        .ok()
        .and_then(|c| c.trailer_cache.get(&key).cloned())
    {
        return hit;
    }

    let tmdb_id = resolve_tmdb_id(client, media_type, raw_id, &api_key, &language).await?;
    let val = tmdb_get_json(client, &format!("/{path_type}/{tmdb_id}/videos"), &api_key, &language)
        .await
        .ok()?;
    let url = pick_best_tmdb_trailer_url(&val);

    if let Ok(mut c) = caches().lock() {
        if c.trailer_cache.len() >= CACHE_CAP {
            c.trailer_cache.clear();
        }
        c.trailer_cache.insert(key, url.clone());
    }
    url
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

    #[test]
    fn built_in_key_gives_no_home_rows_while_user_key_gives_three() {
        let dir = temp_dir("home_rows_key_gate");
        // No user/synced key -> NEVER returns TMDB Home rows even if built-in key is embedded
        assert!(planned_home_row_keys(&dir).is_empty());

        // User key -> returns the 3 TMDB Home row keys
        save_user_tmdb_config(&dir, "dummy_user_key_for_home", "en-US").unwrap();
        let keys = planned_home_row_keys(&dir);
        assert_eq!(
            keys,
            vec![
                "tmdb_trending_movies".to_string(),
                "tmdb_trending_tv".to_string(),
                "tmdb_top_movies".to_string(),
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recommendations_merge_dedupes_excludes_self_and_caps() {
        let mk = |id: &str, mt: &str, title: &str| MediaItem {
            id: id.to_string(),
            media_type: mt.to_string(),
            title: title.to_string(),
            poster_url: None,
            backdrop_url: None,
            logo_url: None,
            year: None,
            rating: None,
            description: None,
            genres: Vec::new(),
            imdb_id: None,
            raw_type: None,
        };
        let recs = vec![
            mk("tmdb:movie:100", "movie", "Self"),
            mk("tmdb:movie:200", "movie", "Rec 1"),
            mk("tmdb:movie:200", "movie", "Rec 1 Dup"),
        ];
        let sim = vec![
            mk("tmdb:movie:200", "movie", "Sim Dup"),
            mk("tmdb:movie:300", "movie", "Sim 1"),
        ];
        let merged = merge_recommendations_and_similar(recs, sim, Some(100), Some("tt0000100"), 20);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "tmdb:movie:200");
        assert_eq!(merged[1].id, "tmdb:movie:300");
    }

    #[test]
    fn person_titles_prefers_person_id_known_for_first_then_newest_deduped() {
        let search = vec![
            serde_json::json!({
                "id": 1,
                "name": "Demo Actor",
                "known_for": [
                    { "id": 10, "media_type": "movie", "title": "Wrong Actor Movie", "release_date": "2020-01-01" }
                ]
            }),
            serde_json::json!({
                "id": 2,
                "name": "Demo Actor",
                "known_for": [
                    { "id": 20, "media_type": "movie", "title": "Known Hit", "release_date": "2018-05-01" }
                ]
            }),
        ];
        let credits = serde_json::json!({
            "cast": [
                { "id": 30, "media_type": "movie", "title": "Older", "release_date": "2015-01-01" },
                { "id": 40, "media_type": "tv", "name": "Newest Show", "first_air_date": "2025-02-01" },
                { "id": 20, "media_type": "movie", "title": "Known Hit", "release_date": "2018-05-01" }
            ],
            "crew": []
        });
        let res = assemble_person_titles(&search, Some(&credits), "Demo Actor", Some(2)).unwrap();
        let ids: Vec<&str> = res.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["tmdb:movie:20", "tmdb:series:40", "tmdb:movie:30"]);
    }

    #[test]
    fn trailer_selection_prefers_official_youtube_trailer() {
        let videos = serde_json::json!({
            "results": [
                { "site": "Vimeo", "key": "12345", "type": "Trailer", "official": true },
                { "site": "YouTube", "key": "teaser1", "type": "Teaser", "official": true },
                { "site": "YouTube", "key": "unoff1", "type": "Trailer", "official": false },
                { "site": "YouTube", "key": "off_tr1", "type": "Trailer", "official": true }
            ]
        });
        assert_eq!(
            pick_best_tmdb_trailer_url(&videos).as_deref(),
            Some("https://www.youtube.com/watch?v=off_tr1")
        );
    }
}
