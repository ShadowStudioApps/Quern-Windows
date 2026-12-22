use futures::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogExtraDef {
    pub name: String,
    #[serde(default)]
    pub is_required: bool,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogDef {
    pub id: String,
    #[serde(rename = "type")]
    pub media_type: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub extra: Vec<CatalogExtraDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAddon {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub logo: Option<String>,
    pub manifest_url: String,
    pub base_url: String,
    pub enabled: bool,
    pub priority: usize,
    pub types: Vec<String>,
    pub supports_meta: bool,
    pub supports_stream: bool,
    #[serde(default)]
    pub supports_subtitles: bool,
    pub catalogs: Vec<CatalogDef>,
    #[serde(default)]
    pub unresolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub media_type: String,
    pub title: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub logo_url: Option<String>,
    pub year: Option<String>,
    pub rating: Option<String>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub raw_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRow {
    pub row_id: String,
    pub title: String,
    pub addon_name: String,
    pub media_type: String,
    pub items: Vec<MediaItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeItem {
    pub id: String,
    pub title: String,
    pub season: u32,
    pub episode: u32,
    pub thumbnail: Option<String>,
    pub overview: Option<String>,
    pub released: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDetail {
    pub id: String,
    pub media_type: String,
    pub title: String,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub logo_url: Option<String>,
    pub year: Option<String>,
    pub rating: Option<String>,
    pub runtime: Option<String>,
    pub description: Option<String>,
    pub genres: Vec<String>,
    pub cast: Vec<String>,
    #[serde(default)]
    pub trailer_url: Option<String>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub raw_type: Option<String>,
    pub episodes: Vec<EpisodeItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSource {
    pub addon_id: String,
    pub addon_name: String,
    pub title: String,
    pub description: String,
    pub url: Option<String>,
    pub info_hash: Option<String>,
    #[serde(default)]
    pub file_idx: Option<usize>,
    pub filename: Option<String>,
    pub size_label: Option<String>,
    pub quality_badge: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub id: String,
    pub url: String,
    pub lang: String,
    pub label: String,
    pub addon_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCue {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

pub fn normalize_manifest_url(raw: &str) -> Result<(String, String), String> {
    let mut trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Err("Addon URL is empty".to_string());
    }
    if trimmed.to_lowercase().starts_with("stremio://") {
        trimmed = format!("https://{}", &trimmed[10..]);
    }
    if !trimmed.to_lowercase().starts_with("http://") && !trimmed.to_lowercase().starts_with("https://") {
        trimmed = format!("https://{trimmed}");
    }
    let manifest_url = if trimmed.ends_with("/manifest.json") || trimmed.contains("/manifest.json?") {
        trimmed
    } else {
        format!("{}/manifest.json", trimmed.trim_end_matches('/'))
    };
    let base_url = manifest_url
        .split('?')
        .next()
        .unwrap_or(&manifest_url)
        .trim_end_matches("/manifest.json")
        .trim_end_matches('/')
        .to_string();
    Ok((manifest_url, base_url))
}

fn resource_supported(manifest: &Value, target: &str) -> bool {
    let Some(arr) = manifest["resources"].as_array() else {
        return false;
    };
    arr.iter().any(|r| {
        if let Some(s) = r.as_str() {
            s == target
        } else if let Some(obj) = r.as_object() {
            obj.get("name").and_then(|v| v.as_str()) == Some(target)
        } else {
            false
        }
    })
}

pub fn parse_manifest_json(
    manifest_url: String,
    base_url: String,
    root: &Value,
) -> Result<InstalledAddon, String> {
    let id = root["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("Manifest missing id")?
        .to_string();
    let name = root["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&id)
        .to_string();
    let version = root["version"].as_str().unwrap_or("1.0.0").to_string();
    let description = root["description"].as_str().unwrap_or_default().to_string();
    let logo = root["logo"].as_str().map(|s| s.to_string());
    let types = root["types"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let catalogs: Vec<CatalogDef> = root["catalogs"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let cid = c["id"].as_str()?.to_string();
                    let ctype = c["type"].as_str()?.to_string();
                    let cname = c["name"].as_str().unwrap_or(&cid).to_string();
                    let extra = c["extra"]
                        .as_array()
                        .map(|ea| {
                            ea.iter()
                                .filter_map(|e| {
                                    Some(CatalogExtraDef {
                                        name: e["name"].as_str()?.to_string(),
                                        is_required: e["isRequired"].as_bool().unwrap_or(false),
                                        options: e["options"]
                                            .as_array()
                                            .map(|oa| {
                                                oa.iter()
                                                    .filter_map(|o| o.as_str().map(|s| s.to_string()))
                                                    .collect()
                                            })
                                            .unwrap_or_default(),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(CatalogDef {
                        id: cid,
                        media_type: ctype,
                        name: cname,
                        extra,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(InstalledAddon {
        id,
        name,
        version,
        description,
        logo,
        manifest_url,
        base_url,
        enabled: true,
        priority: 0,
        types,
        supports_meta: resource_supported(root, "meta"),
        supports_stream: resource_supported(root, "stream"),
        supports_subtitles: resource_supported(root, "subtitles"),
        catalogs,
        unresolved: false,
    })
}

/// Inserts or updates an installed addon matching **by `manifest_url`** (never `id`),
/// so a link from another host can never silently replace a trusted addon.
/// Preserves existing `enabled` and `priority` when updating the same URL.
pub fn upsert_installed_addon(addons: &mut Vec<InstalledAddon>, mut addon: InstalledAddon) {
    if let Some(existing) = addons.iter_mut().find(|a| a.manifest_url == addon.manifest_url) {
        addon.enabled = existing.enabled;
        addon.priority = existing.priority;
        *existing = addon;
    } else {
        addon.priority = addons.len();
        addons.push(addon);
    }
}

pub async fn fetch_manifest_with_client(
    client: &Client,
    raw_url: &str,
) -> Result<InstalledAddon, String> {
    let (manifest_url, base_url) = normalize_manifest_url(raw_url)?;
    let resp = client
        .get(&manifest_url)
        .send()
        .await
        .map_err(|e| format!("Failed to reach addon: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Addon returned HTTP {}", resp.status()));
    }
    let root: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid manifest JSON: {e}"))?;
    parse_manifest_json(manifest_url, base_url, &root)
}

fn parse_meta_item(v: &Value, fallback_type: &str) -> Option<MediaItem> {
    let id = v["id"].as_str()?.trim().to_string();
    let title = v["name"]
        .as_str()
        .or_else(|| v["title"].as_str())?
        .trim()
        .to_string();
    if id.is_empty() || title.is_empty() {
        return None;
    }
    let media_type = v["type"].as_str().unwrap_or(fallback_type).to_string();
    let year = v["releaseInfo"]
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| v["year"].as_u64().map(|y| y.to_string()))
        .or_else(|| v["year"].as_str().map(|s| s.to_string()));
    let rating = v["imdbRating"]
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| v["imdbRating"].as_f64().map(|f| format!("{f:.1}")));
    let genres = v["genres"]
        .as_array()
        .map(|a| a.iter().filter_map(|g| g.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let imdb_id = v["imdb_id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            if id.starts_with("tt") {
                Some(id.split(':').next().unwrap_or(&id).to_string())
            } else {
                None
            }
        });
    let raw_type = custom_raw_type(&media_type);

    Some(MediaItem {
        id,
        media_type,
        title,
        poster_url: v["poster"].as_str().map(|s| s.to_string()),
        backdrop_url: v["background"].as_str().map(|s| s.to_string()),
        logo_url: v["logo"].as_str().map(|s| s.to_string()),
        year,
        rating,
        description: v["description"].as_str().map(|s| s.to_string()),
        genres,
        imdb_id,
        raw_type,
    })
}

fn custom_raw_type(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "movie" | "series" | "tv" | "channel" | "other" => None,
        _ => Some(trimmed.to_string()),
    }
}

pub const MANIFEST_REFRESH_INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;
pub const MANIFEST_REFRESH_TIMEOUT_SECS: u64 = 10;

pub fn should_auto_refresh_manifests(
    last_refresh_ms: u64,
    now_ms: u64,
    safe_mode_active: bool,
) -> bool {
    if safe_mode_active {
        return false;
    }
    if last_refresh_ms == 0 {
        return true;
    }
    now_ms.saturating_sub(last_refresh_ms) >= MANIFEST_REFRESH_INTERVAL_MS
}

#[derive(Debug, Clone)]
pub struct HomeCatalogSpec {
    pub row_id: String,
    pub visibility_key: String,
    pub title: String,
    pub addon_name: String,
    pub media_type: String,
    pub url: String,
}

/// Plans visible Home addon catalog specs in addon priority + manifest order.
/// Catalogs whose required extras (except `search`) all declare non-empty `options`
/// are included with the first option, titled `<Catalog> · <option>`, unless hidden.
pub fn plan_addon_home_specs(
    addons: &[InstalledAddon],
    hidden_keys: &HashSet<String>,
) -> Vec<HomeCatalogSpec> {
    let mut specs: Vec<HomeCatalogSpec> = Vec::new();
    let mut enabled: Vec<&InstalledAddon> = addons
        .iter()
        .filter(|a| a.enabled && !a.unresolved)
        .collect();
    enabled.sort_by_key(|a| a.priority);
    let mut used_ids: HashSet<String> = HashSet::new();

    for addon in enabled {
        for cat in &addon.catalogs {
            let vis_key = format!("{}:{}:{}", addon.id, cat.media_type, cat.id);
            if hidden_keys.contains(&vis_key) {
                continue;
            }
            let required: Vec<&CatalogExtraDef> =
                cat.extra.iter().filter(|e| e.is_required).collect();
            if required.iter().any(|e| e.name == "search") {
                continue;
            }
            let base_name = if cat.name.trim().is_empty() {
                if cat.id.trim().is_empty() {
                    format!("{} ({})", addon.name, cat.media_type)
                } else {
                    cat.id.clone()
                }
            } else {
                cat.name.clone()
            };
            let (url, row_title) = if required.is_empty() {
                (
                    format!(
                        "{}/catalog/{}/{}.json",
                        addon.base_url,
                        urlencoding::encode(&cat.media_type),
                        urlencoding::encode(&cat.id)
                    ),
                    base_name,
                )
            } else if required.iter().all(|e| !e.options.is_empty()) {
                let first_opt = &required[0].options[0];
                let extra_seg = required
                    .iter()
                    .map(|e| format!("{}={}", e.name, urlencoding::encode(&e.options[0])))
                    .collect::<Vec<_>>()
                    .join("&");
                (
                    format!(
                        "{}/catalog/{}/{}/{}.json",
                        addon.base_url,
                        urlencoding::encode(&cat.media_type),
                        urlencoding::encode(&cat.id),
                        extra_seg
                    ),
                    format!("{} · {}", base_name, first_opt),
                )
            } else {
                continue;
            };
            let mut row_id = vis_key.clone();
            if !used_ids.insert(row_id.clone()) {
                let mut suffix = 2usize;
                while !used_ids.insert(format!("{vis_key}#{suffix}")) {
                    suffix += 1;
                }
                row_id = format!("{vis_key}#{suffix}");
            }
            specs.push(HomeCatalogSpec {
                row_id,
                visibility_key: vis_key,
                title: row_title,
                addon_name: addon.name.clone(),
                media_type: cat.media_type.clone(),
                url,
            });
        }
    }
    specs
}

/// Orders `default_keys` according to `home_row_order`: custom keys first (skipping missing),
/// then remaining default keys in their original order.
pub fn apply_home_row_order_keys(
    default_keys: Vec<String>,
    home_row_order: &[String],
) -> Vec<String> {
    if home_row_order.is_empty() || default_keys.len() <= 1 {
        return default_keys;
    }
    let available: HashSet<String> = default_keys.iter().cloned().collect();
    let mut ordered = Vec::with_capacity(default_keys.len());
    let mut placed: HashSet<String> = HashSet::with_capacity(default_keys.len());
    for key in home_row_order {
        if available.contains(key) && placed.insert(key.clone()) {
            ordered.push(key.clone());
        }
    }
    for key in default_keys {
        if placed.insert(key.clone()) {
            ordered.push(key);
        }
    }
    ordered
}

pub async fn fetch_catalog_spec_row(client: &Client, spec: &HomeCatalogSpec) -> Option<CatalogRow> {
    let resp = client.get(&spec.url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let root: Value = resp.json().await.ok()?;
    let items: Vec<MediaItem> = root["metas"]
        .as_array()?
        .iter()
        .take(24)
        .filter_map(|m| parse_meta_item(m, &spec.media_type))
        .collect();
    if items.is_empty() {
        return None;
    }
    Some(CatalogRow {
        row_id: spec.row_id.clone(),
        title: spec.title.clone(),
        addon_name: spec.addon_name.clone(),
        media_type: spec.media_type.clone(),
        items,
    })
}

pub async fn fetch_home_rows(
    client: &Client,
    addons: &[InstalledAddon],
    hidden_keys: &HashSet<String>,
) -> Vec<CatalogRow> {
    let specs = plan_addon_home_specs(addons, hidden_keys);
    let futs = specs.into_iter().map(|spec| {
        let c = client.clone();
        async move { fetch_catalog_spec_row(&c, &spec).await }
    });
    join_all(futs).await.into_iter().flatten().collect()
}

/// Searches a single enabled addon across its search-capable catalogs (10 s timeout, capped at `limit`).
pub async fn search_single_addon(
    client: &Client,
    addon: &InstalledAddon,
    query: &str,
    limit: usize,
) -> Result<Vec<MediaItem>, String> {
    let q = query.trim();
    if q.is_empty() || !addon.enabled || addon.unresolved {
        return Ok(Vec::new());
    }
    let urls: Vec<(String, String)> = addon
        .catalogs
        .iter()
        .filter(|cat| cat.extra.iter().any(|e| e.name == "search"))
        .map(|cat| {
            let url = format!(
                "{}/catalog/{}/{}/search={}.json",
                addon.base_url,
                urlencoding::encode(&cat.media_type),
                urlencoding::encode(&cat.id),
                urlencoding::encode(q)
            );
            (url, cat.media_type.clone())
        })
        .collect();
    if urls.is_empty() {
        return Ok(Vec::new());
    }

    let futs = urls.into_iter().map(|(url, mtype)| {
        let c = client.clone();
        async move {
            let resp = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                c.get(&url).send(),
            )
            .await
            .map_err(|_| "Addon search timeout".to_string())?
            .map_err(|e| format!("Addon search error: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("HTTP {}", resp.status().as_u16()));
            }
            let root: Value = resp
                .json()
                .await
                .map_err(|e| format!("Addon JSON error: {e}"))?;
            let items: Vec<MediaItem> = root["metas"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .take(limit)
                        .filter_map(|m| parse_meta_item(m, &mtype))
                        .collect()
                })
                .unwrap_or_default();
            Ok::<Vec<MediaItem>, String>(items)
        }
    });

    let results = join_all(futs).await;
    let mut any_ok = false;
    let mut last_err = String::new();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for res in results {
        match res {
            Ok(batch) => {
                any_ok = true;
                for item in batch {
                    if out.len() >= limit {
                        break;
                    }
                    let key = format!("{}:{}", item.media_type, item.id);
                    if seen.insert(key) {
                        out.push(item);
                    }
                }
            }
            Err(e) => last_err = e,
        }
    }
    if any_ok {
        Ok(out)
    } else {
        Err(if last_err.is_empty() {
            "Addon search failed".to_string()
        } else {
            last_err
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPageResult {
    pub items: Vec<MediaItem>,
    pub raw_count: usize,
    pub last_page: bool,
}

/// Fetches one Discover page from an addon catalog, preserving custom `raw_type` (e.g. `anime`)
/// and enforcing an 8 s per-request timeout.
pub async fn fetch_discover_catalog_page(
    client: &Client,
    addon: &InstalledAddon,
    raw_type: &str,
    catalog_id: &str,
    genre: Option<&str>,
    extra_params: &std::collections::HashMap<String, String>,
    skip: Option<usize>,
) -> Result<CatalogPageResult, String> {
    if !addon.enabled || addon.unresolved {
        return Err("Addon disabled".to_string());
    }
    let mut parts: Vec<String> = Vec::new();
    if let Some(g) = genre.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("genre={}", urlencoding::encode(g)));
    }
    let mut extra_keys: Vec<&String> = extra_params.keys().collect();
    extra_keys.sort();
    for k in extra_keys {
        if let Some(v) = extra_params.get(k) {
            if !v.trim().is_empty() {
                parts.push(format!(
                    "{}={}",
                    urlencoding::encode(k),
                    urlencoding::encode(v.trim())
                ));
            }
        }
    }
    if let Some(s) = skip.filter(|&v| v > 0) {
        parts.push(format!("skip={s}"));
    }
    let url = if parts.is_empty() {
        format!(
            "{}/catalog/{}/{}.json",
            addon.base_url,
            urlencoding::encode(raw_type),
            urlencoding::encode(catalog_id)
        )
    } else {
        format!(
            "{}/catalog/{}/{}/{}.json",
            addon.base_url,
            urlencoding::encode(raw_type),
            urlencoding::encode(catalog_id),
            parts.join("&")
        )
    };
    let resp = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        client.get(&url).send(),
    )
    .await
    .map_err(|_| "Discover catalog timeout".to_string())?
    .map_err(|e| format!("Discover catalog error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let root: Value = resp
        .json()
        .await
        .map_err(|e| format!("Discover JSON error: {e}"))?;
    let metas = root["metas"].as_array().cloned().unwrap_or_default();
    let raw_count = metas.len();
    let items: Vec<MediaItem> = metas
        .iter()
        .filter_map(|m| parse_meta_item(m, raw_type))
        .collect();
    let last_page = raw_count == 0;
    Ok(CatalogPageResult {
        items,
        raw_count,
        last_page,
    })
}

pub async fn search_addons(
    client: &Client,
    addons: &[InstalledAddon],
    query: &str,
) -> Vec<MediaItem> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let mut urls: Vec<(String, String)> = Vec::new();
    for addon in addons.iter().filter(|a| a.enabled && !a.unresolved) {
        for cat in &addon.catalogs {
            if cat.extra.iter().any(|e| e.name == "search") {
                let url = format!(
                    "{}/catalog/{}/{}/search={}.json",
                    addon.base_url,
                    urlencoding::encode(&cat.media_type),
                    urlencoding::encode(&cat.id),
                    urlencoding::encode(q)
                );
                urls.push((url, cat.media_type.clone()));
            }
        }
    }

    let futs = urls.into_iter().map(|(url, mtype)| {
        let c = client.clone();
        async move {
            let resp = c.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let items: Vec<MediaItem> = root["metas"]
                .as_array()?
                .iter()
                .take(20)
                .filter_map(|m| parse_meta_item(m, &mtype))
                .collect();
            Some(items)
        }
    });

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for batch in join_all(futs).await.into_iter().flatten() {
        for item in batch {
            let key = format!("{}:{}", item.media_type, item.id);
            if seen.insert(key) {
                out.push(item);
            }
        }
    }
    out
}

fn extract_stremio_trailer_url(meta: &Value) -> Option<String> {
    if let Some(arr) = meta["trailers"].as_array() {
        for t in arr {
            let source = t["source"].as_str().map(str::trim).unwrap_or("");
            let ttype = t["type"].as_str().unwrap_or("").to_ascii_lowercase();
            if !source.is_empty() && (ttype == "trailer" || ttype.is_empty()) {
                if source.starts_with("https://") || source.starts_with("http://") {
                    return Some(source.to_string());
                }
                if source
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                {
                    return Some(format!("https://www.youtube.com/watch?v={source}"));
                }
            }
        }
    }
    if let Some(arr) = meta["trailerStreams"].as_array() {
        for s in arr {
            if let Some(yt) = s["ytId"]
                .as_str()
                .map(str::trim)
                .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
            {
                return Some(format!("https://www.youtube.com/watch?v={yt}"));
            }
        }
    }
    None
}

pub async fn fetch_meta_detail(
    client: &Client,
    addons: &[InstalledAddon],
    media_type: &str,
    id: &str,
) -> Result<MediaDetail, String> {
    let mut candidates: Vec<&InstalledAddon> = addons
        .iter()
        .filter(|a| a.enabled && !a.unresolved && a.supports_meta)
        .collect();
    candidates.sort_by_key(|a| a.priority);

    for addon in candidates {
        let url = format!(
            "{}/meta/{}/{}.json",
            addon.base_url,
            urlencoding::encode(media_type),
            urlencoding::encode(id)
        );
        if let Ok(resp) = client.get(&url).send().await {
            if !resp.status().is_success() {
                continue;
            }
            if let Ok(root) = resp.json::<Value>().await {
                if let Some(meta) = root.get("meta").filter(|v| v.is_object()) {
                    let title = meta["name"]
                        .as_str()
                        .unwrap_or(id)
                        .to_string();
                    let episodes: Vec<EpisodeItem> = meta["videos"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|ep| {
                                    let eid = ep["id"].as_str()?.to_string();
                                    let season = ep["season"].as_u64().unwrap_or(1) as u32;
                                    let episode = ep["episode"].as_u64().or_else(|| ep["number"].as_u64()).unwrap_or(1) as u32;
                                    let etitle = ep["title"]
                                        .as_str()
                                        .or_else(|| ep["name"].as_str())
                                        .unwrap_or("Episode")
                                        .to_string();
                                    Some(EpisodeItem {
                                        id: eid,
                                        title: etitle,
                                        season,
                                        episode,
                                        thumbnail: ep["thumbnail"].as_str().map(|s| s.to_string()),
                                        overview: ep["overview"].as_str().map(|s| s.to_string()),
                                        released: ep["released"].as_str().map(|s| s.chars().take(10).collect()),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();

                    return Ok(MediaDetail {
                        id: id.to_string(),
                        media_type: media_type.to_string(),
                        title,
                        poster_url: meta["poster"].as_str().map(|s| s.to_string()),
                        backdrop_url: meta["background"].as_str().map(|s| s.to_string()),
                        logo_url: meta["logo"].as_str().map(|s| s.to_string()),
                        year: meta["releaseInfo"]
                            .as_str()
                            .map(|s| s.to_string())
                            .or_else(|| meta["year"].as_u64().map(|y| y.to_string())),
                        rating: meta["imdbRating"].as_str().map(|s| s.to_string()),
                        runtime: meta["runtime"].as_str().map(|s| s.to_string()),
                        description: meta["description"].as_str().map(|s| s.to_string()),
                        genres: meta["genres"]
                            .as_array()
                            .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
                            .unwrap_or_default(),
                        cast: meta["cast"]
                            .as_array()
                            .map(|a| a.iter().take(8).filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
                            .unwrap_or_default(),
                        trailer_url: extract_stremio_trailer_url(meta),
                        imdb_id: meta["imdb_id"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                            .or_else(|| {
                                if id.starts_with("tt") {
                                    Some(id.split(':').next().unwrap_or(id).to_string())
                                } else {
                                    None
                                }
                            }),
                        raw_type: custom_raw_type(media_type),
                        episodes,
                    });
                }
            }
        }
    }

    Err("No installed metadata addon returned details for this title".to_string())
}

fn format_bytes(bytes: u64) -> String {
    if bytes >= 1_073_741_824 {
        format!("{:.2} GB", bytes as f64 / 1_073_741_824.0)
    } else if bytes >= 1_048_576 {
        format!("{:.0} MB", bytes as f64 / 1_048_576.0)
    } else {
        format!("{bytes} B")
    }
}

fn detect_quality(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    if lower.contains("2160p") || lower.contains("4k") || lower.contains("uhd") {
        Some("4K".to_string())
    } else if lower.contains("1080p") {
        Some("1080p".to_string())
    } else if lower.contains("720p") {
        Some("720p".to_string())
    } else {
        None
    }
}

pub async fn fetch_streams_for_item(
    client: &Client,
    addons: &[InstalledAddon],
    media_type: &str,
    stream_id: &str,
) -> Vec<StreamSource> {
    let mut candidates: Vec<&InstalledAddon> = addons
        .iter()
        .filter(|a| a.enabled && !a.unresolved && a.supports_stream)
        .collect();
    candidates.sort_by_key(|a| a.priority);

    let futs = candidates.into_iter().map(|addon| {
        let c = client.clone();
        let addon_id = addon.id.clone();
        let addon_name = addon.name.clone();
        let url = format!(
            "{}/stream/{}/{}.json",
            addon.base_url,
            urlencoding::encode(media_type),
            urlencoding::encode(stream_id)
        );
        async move {
            let resp = c.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let list: Vec<StreamSource> = root["streams"]
                .as_array()?
                .iter()
                .filter_map(|s| {
                    let stream_url = s["url"].as_str().map(|u| u.to_string());
                    let info_hash = s["infoHash"].as_str().map(|h| h.to_string());
                    let file_idx = s["fileIdx"].as_u64().map(|n| n as usize);
                    if stream_url.is_none() && info_hash.is_none() {
                        return None;
                    }
                    let title = s["name"]
                        .as_str()
                        .unwrap_or(&addon_name)
                        .replace('\n', " ")
                        .trim()
                        .to_string();
                    let description = s["description"]
                        .as_str()
                        .or_else(|| s["title"].as_str())
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    let hints = &s["behaviorHints"];
                    let filename = hints["filename"].as_str().map(|f| f.to_string());
                    let size_label = hints["videoSize"].as_u64().map(format_bytes);
                    let combined = format!("{title} {description} {}", filename.as_deref().unwrap_or(""));
                    let quality_badge = detect_quality(&combined);
                    Some(StreamSource {
                        addon_id: addon_id.clone(),
                        addon_name: addon_name.clone(),
                        title,
                        description,
                        url: stream_url,
                        info_hash,
                        file_idx,
                        filename,
                        size_label,
                        quality_badge,
                    })
                })
                .collect();
            Some(list)
        }
    });

    join_all(futs).await.into_iter().flatten().flatten().collect()
}

fn friendly_lang_name(code: &str) -> String {
    match code.trim().to_lowercase().as_str() {
        "ara" | "ar" | "arabic" => "العربية (Arabic)".to_string(),
        "eng" | "en" | "english" => "English".to_string(),
        "fre" | "fra" | "fr" => "Français".to_string(),
        "spa" | "es" => "Español".to_string(),
        "ger" | "deu" | "de" => "Deutsch".to_string(),
        "tur" | "tr" => "Türkçe".to_string(),
        "ita" | "it" => "Italiano".to_string(),
        "por" | "pt" | "pob" => "Português".to_string(),
        "rus" | "ru" => "Русский".to_string(),
        "jpn" | "ja" => "日本語".to_string(),
        "kor" | "ko" => "한국어".to_string(),
        other => other.to_uppercase(),
    }
}

pub fn looks_like_subtitle_addon(addon: &InstalledAddon) -> bool {
    if addon.supports_subtitles {
        return true;
    }
    let name_l = addon.name.to_lowercase();
    let id_l = addon.id.to_lowercase();
    name_l.contains("sub")
        || id_l.contains("sub")
        || (!addon.supports_meta && !addon.supports_stream && addon.catalogs.is_empty())
}

pub async fn fetch_subtitles_for_item(
    client: &Client,
    addons: &[InstalledAddon],
    media_type: &str,
    stream_id: &str,
    preferred_lang: &str,
) -> Vec<SubtitleTrack> {
    let mut candidates: Vec<&InstalledAddon> = addons
        .iter()
        .filter(|a| a.enabled && !a.unresolved && looks_like_subtitle_addon(a))
        .collect();
    candidates.sort_by_key(|a| a.priority);

    let futs = candidates.into_iter().map(|addon| {
        let c = client.clone();
        let addon_name = addon.name.clone();
        let url = format!(
            "{}/subtitles/{}/{}.json",
            addon.base_url,
            urlencoding::encode(media_type),
            urlencoding::encode(stream_id)
        );
        async move {
            let resp = c.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let list: Vec<SubtitleTrack> = root["subtitles"]
                .as_array()?
                .iter()
                .enumerate()
                .filter_map(|(i, s)| {
                    let sub_url = s["url"].as_str()?.trim().to_string();
                    if sub_url.is_empty() {
                        return None;
                    }
                    let lang = s["lang"].as_str().unwrap_or("und").trim().to_string();
                    let id = s["id"]
                        .as_str()
                        .map(|v| v.to_string())
                        .unwrap_or_else(|| format!("{addon_name}_{lang}_{i}"));
                    Some(SubtitleTrack {
                        id,
                        url: sub_url,
                        label: friendly_lang_name(&lang),
                        lang,
                        addon_name: addon_name.clone(),
                    })
                })
                .collect();
            Some(list)
        }
    });

    let mut all: Vec<SubtitleTrack> = join_all(futs).await.into_iter().flatten().flatten().collect();
    let pref = preferred_lang.to_lowercase();
    all.sort_by_key(|s| {
        let l = s.lang.to_lowercase();
        let is_pref = (pref == "ar" && (l == "ara" || l == "ar" || l.contains("arab")))
            || (pref == "en" && (l == "eng" || l == "en" || l.contains("eng")));
        let is_ar = l == "ara" || l == "ar";
        let is_en = l == "eng" || l == "en";
        if is_pref {
            0
        } else if is_ar {
            1
        } else if is_en {
            2
        } else {
            3
        }
    });
    all
}

fn decode_subtitle_bytes(bytes: &[u8]) -> String {
    // Handle UTF-8 BOM
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).to_string();
    }
    // Handle UTF-16 LE/BE BOM
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    // Try strict UTF-8 first
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // Fallback to Windows-1256 (standard legacy Arabic SRT encoding)
    let (cow, _, _) = encoding_rs::WINDOWS_1256.decode(bytes);
    cow.into_owned()
}

fn parse_timestamp_sec(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<&str> = clean.split(':').collect();
    match parts.len() {
        3 => {
            let h: f64 = parts[0].trim().parse().ok()?;
            let m: f64 = parts[1].trim().parse().ok()?;
            let s: f64 = parts[2].trim().split_whitespace().next()?.parse().ok()?;
            Some(h * 3600.0 + m * 60.0 + s)
        }
        2 => {
            let m: f64 = parts[0].trim().parse().ok()?;
            let s: f64 = parts[1].trim().split_whitespace().next()?.parse().ok()?;
            Some(m * 60.0 + s)
        }
        _ => None,
    }
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut in_brace = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            '{' => in_brace = true,
            '}' => in_brace = false,
            _ if !in_tag && !in_brace => out.push(ch),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

pub fn parse_srt_or_vtt(raw_text: &str) -> Vec<SubtitleCue> {
    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    let lines: Vec<&str> = normalized.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i].trim();
        if let Some(arrow_pos) = line.find("-->") {
            let start_part = &line[..arrow_pos];
            let end_part = &line[arrow_pos + 3..];
            if let (Some(start_sec), Some(end_sec)) =
                (parse_timestamp_sec(start_part), parse_timestamp_sec(end_part))
            {
                i += 1;
                let mut text_lines = Vec::new();
                while i < lines.len() && !lines[i].trim().is_empty() {
                    let cleaned = strip_html_tags(lines[i]);
                    if !cleaned.is_empty() {
                        text_lines.push(cleaned);
                    }
                    i += 1;
                }
                if !text_lines.is_empty() && end_sec > start_sec {
                    cues.push(SubtitleCue {
                        start_sec,
                        end_sec,
                        text: text_lines.join("\n"),
                    });
                }
                continue;
            }
        }
        i += 1;
    }
    cues
}

pub async fn fetch_and_parse_subtitle(client: &Client, url: &str) -> Result<Vec<SubtitleCue>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch subtitle: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Subtitle host returned HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("Failed reading subtitle: {e}"))?;
    let text = decode_subtitle_bytes(&bytes);
    let cues = parse_srt_or_vtt(&text);
    if cues.is_empty() {
        return Err("No valid subtitle cues found in file".to_string());
    }
    Ok(cues)
}

#[cfg(test)]
mod home_planning_tests {
    use super::*;

    fn make_addon(id: &str, name: &str, priority: usize, catalogs: Vec<CatalogDef>) -> InstalledAddon {
        InstalledAddon {
            id: id.to_string(),
            name: name.to_string(),
            version: "1.0.0".to_string(),
            description: String::new(),
            logo: None,
            manifest_url: format!("https://example.invalid/{id}/manifest.json"),
            base_url: format!("https://example.invalid/{id}"),
            enabled: true,
            priority,
            types: vec!["movie".to_string()],
            supports_meta: true,
            supports_stream: true,
            supports_subtitles: false,
            catalogs,
            unresolved: false,
        }
    }

    #[test]
    fn manifest_refresh_respects_6h_throttle_and_safe_mode() {
        let base = 1_750_000_000_000u64;
        assert!(should_auto_refresh_manifests(0, base, false));
        assert!(!should_auto_refresh_manifests(0, base, true));
        assert!(!should_auto_refresh_manifests(base, base + MANIFEST_REFRESH_INTERVAL_MS - 1, false));
        assert!(should_auto_refresh_manifests(base, base + MANIFEST_REFRESH_INTERVAL_MS, false));
        assert!(!should_auto_refresh_manifests(base, base + MANIFEST_REFRESH_INTERVAL_MS + 5_000, true));
    }

    #[test]
    fn extra_with_options_catalog_titles_and_hidden_keys() {
        let addon = make_addon(
            "demo.cat",
            "Demo",
            0,
            vec![
                CatalogDef {
                    id: "genre_cat".to_string(),
                    media_type: "movie".to_string(),
                    name: "Top Genres".to_string(),
                    extra: vec![CatalogExtraDef {
                        name: "genre".to_string(),
                        is_required: true,
                        options: vec!["Action".to_string(), "Drama".to_string()],
                    }],
                },
                CatalogDef {
                    id: "search_only".to_string(),
                    media_type: "movie".to_string(),
                    name: "Search".to_string(),
                    extra: vec![CatalogExtraDef {
                        name: "search".to_string(),
                        is_required: true,
                        options: vec![],
                    }],
                },
                CatalogDef {
                    id: "hidden_cat".to_string(),
                    media_type: "movie".to_string(),
                    name: "Hidden".to_string(),
                    extra: vec![],
                },
            ],
        );
        let mut hidden = HashSet::new();
        hidden.insert("demo.cat:movie:hidden_cat".to_string());

        let specs = plan_addon_home_specs(&[addon], &hidden);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].title, "Top Genres · Action");
        assert!(specs[0].url.ends_with("/catalog/movie/genre_cat/genre=Action.json"));
    }

    #[test]
    fn home_row_order_puts_custom_first_then_default() {
        let defaults = vec![
            "server_s1_latest".to_string(),
            "tmdb_trending_movies".to_string(),
            "a1:movie:top".to_string(),
            "a2:series:pop".to_string(),
        ];
        let custom = vec![
            "a2:series:pop".to_string(),
            "missing_key".to_string(),
            "server_s1_latest".to_string(),
        ];
        let ordered = apply_home_row_order_keys(defaults, &custom);
        assert_eq!(
            ordered,
            vec![
                "a2:series:pop".to_string(),
                "server_s1_latest".to_string(),
                "tmdb_trending_movies".to_string(),
                "a1:movie:top".to_string(),
            ]
        );
    }
}
