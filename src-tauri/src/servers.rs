use crate::account::{dpapi_protect_string, dpapi_unprotect_string};
use crate::addons::{CatalogRow, EpisodeItem, MediaDetail, MediaItem, StreamSource};
use crate::crypto::{b64url_decode, b64url_encode};
use crate::tmdb::scrub_secret;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures::future::join_all;
use rand::RngCore;
use reqwest::{redirect, Client, Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024; // 8 MB cap

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MediaServerType {
    #[serde(rename = "JELLYFIN")]
    Jellyfin,
    #[serde(rename = "EMBY")]
    Emby,
    #[serde(rename = "PLEX")]
    Plex,
    #[serde(rename = "WEBDAV")]
    WebDav,
}

impl MediaServerType {
    pub fn wire_name(&self) -> &'static str {
        match self {
            Self::Jellyfin => "JELLYFIN",
            Self::Emby => "EMBY",
            Self::Plex => "PLEX",
            Self::WebDav => "WEBDAV",
        }
    }

    pub fn from_wire_name(s: &str) -> Option<Self> {
        match s.trim() {
            "JELLYFIN" => Some(Self::Jellyfin),
            "EMBY" => Some(Self::Emby),
            "PLEX" => Some(Self::Plex),
            "WEBDAV" => Some(Self::WebDav),
            _ => None,
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Jellyfin => "Jellyfin",
            Self::Emby => "Emby",
            Self::Plex => "Plex",
            Self::WebDav => "WebDAV",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaServerConfig {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: MediaServerType,
    pub base_url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// Non-secret server record returned to the frontend (never includes token or password).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicMediaServer {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: MediaServerType,
    pub base_url: String,
    pub username: String,
    pub enabled: bool,
    pub has_token: bool,
    pub has_password: bool,
    pub sync_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInput {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: MediaServerType,
    pub base_url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTestResult {
    pub success: bool,
    pub message: String,
    pub server: Option<PublicMediaServer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavEntry {
    pub name: String,
    pub item_id: String,
    pub path: String,
    pub is_directory: bool,
    pub is_video: bool,
}

#[derive(Debug, Clone)]
pub struct ServerImageResponse {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

pub fn is_server_stream_ref(url: &str) -> bool {
    url.trim().starts_with("quern-server://")
}

impl PublicMediaServer {
    pub fn from_config(cfg: &MediaServerConfig, sync_ready: bool) -> Self {
        Self {
            id: cfg.id.clone(),
            name: cfg.name.clone(),
            server_type: cfg.server_type,
            base_url: cfg.base_url.clone(),
            username: cfg.username.clone(),
            enabled: cfg.enabled,
            has_token: !cfg.token.trim().is_empty(),
            has_password: !cfg.password.is_empty(),
            sync_ready,
        }
    }
}

pub fn generate_uuid_v4() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

pub fn to_public(cfg: &MediaServerConfig, sync_ready: bool) -> PublicMediaServer {
    PublicMediaServer {
        id: cfg.id.clone(),
        name: cfg.name.clone(),
        server_type: cfg.server_type,
        base_url: cfg.base_url.clone(),
        username: cfg.username.clone(),
        enabled: cfg.enabled,
        has_token: !cfg.token.trim().is_empty(),
        has_password: !cfg.password.trim().is_empty(),
        sync_ready,
    }
}

// =========================================================================
// DPAPI Storage (`servers.dpapi`, atomic tmp + rename)
// =========================================================================

fn servers_file_path(config_dir: &PathBuf) -> PathBuf {
    config_dir.join("servers.dpapi")
}

pub fn load_all_servers(config_dir: &PathBuf) -> Vec<MediaServerConfig> {
    let Ok(raw) = fs::read_to_string(servers_file_path(config_dir)) else {
        return Vec::new();
    };
    let Some(plain) = dpapi_unprotect_string(&raw) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<MediaServerConfig>>(&plain).unwrap_or_default()
}

pub fn save_all_servers(
    config_dir: &PathBuf,
    servers: &[MediaServerConfig],
) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Failed creating config dir: {e}"))?;
    let path = servers_file_path(config_dir);
    if servers.is_empty() {
        let _ = fs::remove_file(&path);
        return Ok(());
    }
    let json = serde_json::to_string(servers).map_err(|e| e.to_string())?;
    let protected = dpapi_protect_string(&json)?;
    let tmp = config_dir.join("servers.dpapi.tmp");
    fs::write(&tmp, protected).map_err(|e| format!("Failed writing servers: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed committing servers: {e}"))?;
    Ok(())
}

pub fn clear_all_servers(config_dir: &PathBuf) {
    let _ = fs::remove_file(servers_file_path(config_dir));
}

pub fn scrub_server_error(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for s in secrets {
        out = scrub_secret(&out, s);
    }
    out
}

fn scrub_with_all(config_dir: &PathBuf, extra: &[&str], text: &str) -> String {
    let stored = load_all_servers(config_dir);
    let mut secrets: Vec<&str> = Vec::new();
    for s in &stored {
        if !s.token.trim().is_empty() {
            secrets.push(s.token.as_str());
        }
        if !s.password.trim().is_empty() {
            secrets.push(s.password.as_str());
        }
    }
    for e in extra {
        if !e.trim().is_empty() {
            secrets.push(e.trim());
        }
    }
    scrub_server_error(text, &secrets)
}

// =========================================================================
// Origin Guard (exact scheme + host + port; refuses cross-origin redirects)
// =========================================================================

pub fn parse_server_origin(base_url: &str) -> Result<Url, String> {
    let url = Url::parse(base_url.trim()).map_err(|_| "Invalid server URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Server URL must use http:// or https://".to_string());
    }
    if url.host_str().is_none() {
        return Err("Server URL must include a host".to_string());
    }
    Ok(url)
}

pub fn is_same_origin(base: &Url, target: &Url) -> bool {
    base.scheme().eq_ignore_ascii_case(target.scheme())
        && base.host_str().map(|h| h.to_ascii_lowercase())
            == target.host_str().map(|h| h.to_ascii_lowercase())
        && base.port_or_known_default() == target.port_or_known_default()
}

pub fn validate_same_origin_url(base_url: &str, target_url: &str) -> Result<Url, String> {
    let base = parse_server_origin(base_url)?;
    let target = Url::parse(target_url.trim()).map_err(|_| "Invalid target URL".to_string())?;
    if !is_same_origin(&base, &target) {
        return Err("Refused cross-origin media server request".to_string());
    }
    Ok(target)
}

fn client_for_origin(base_url: &str) -> Result<Client, String> {
    let origin = parse_server_origin(base_url)?;
    let policy = redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 3 {
            return attempt.error("Too many redirects");
        }
        if !is_same_origin(&origin, attempt.url()) {
            return attempt.error("Refused cross-origin redirect");
        }
        attempt.follow()
    });
    Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(policy)
        .user_agent(format!("QuernWindows/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

// =========================================================================
// IDs, Row Keys, Image Scheme URLs (`quernsrv://img/<serverId>/<path>`)
// =========================================================================

pub fn server_item_id(server_id: &str, raw_id: &str) -> String {
    format!("srv:{server_id}:{raw_id}")
}

pub fn dav_item_id(server_id: &str, full_url: &str) -> String {
    format!("dav:{server_id}:{}", b64url_encode(full_url.as_bytes()))
}

pub fn decode_dav_url(item_id: &str) -> Option<(String, String)> {
    let rest = item_id.strip_prefix("dav:")?;
    let (server_id, encoded) = rest.split_once(':')?;
    let bytes = b64url_decode(encoded).ok()?;
    let url = String::from_utf8(bytes).ok()?;
    Some((server_id.to_string(), url))
}

pub fn parse_srv_item_id(item_id: &str) -> Option<(String, String)> {
    let rest = item_id.strip_prefix("srv:")?;
    let (server_id, raw_id) = rest.split_once(':')?;
    if server_id.is_empty() || raw_id.is_empty() {
        return None;
    }
    Some((server_id.to_string(), raw_id.to_string()))
}

pub fn server_row_id(server: &MediaServerConfig) -> String {
    match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => format!("server_{}_latest", server.id),
        MediaServerType::Plex => format!("server_{}_recent", server.id),
        MediaServerType::WebDav => format!("server_{}_files", server.id),
    }
}

pub fn make_scheme_image_url(server_id: &str, relative_path: &str) -> String {
    let clean = relative_path.trim_start_matches('/');
    format!("quernsrv://img/{server_id}/{clean}")
}

pub fn parse_scheme_image_url(url: &str) -> Option<(String, String)> {
    let rest = url
        .strip_prefix("quernsrv://img/")
        .or_else(|| url.strip_prefix("http://quernsrv.localhost/img/"))
        .or_else(|| url.strip_prefix("https://quernsrv.localhost/img/"))?;
    let (server_id, path) = rest.split_once('/')?;
    if server_id.is_empty() || path.is_empty() || path.contains("..") {
        return None;
    }
    Some((server_id.to_string(), format!("/{path}")))
}

fn is_video_name(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    [".mkv", ".mp4", ".avi", ".mov", ".m4v", ".webm", ".ts", ".m2ts"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn clean_media_title(filename: &str) -> String {
    let stem = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename);
    stem.replace('.', " ").replace('_', " ").trim().to_string()
}

pub fn auth_headers_for_server(server: &MediaServerConfig) -> Vec<(String, String)> {
    match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            if server.token.trim().is_empty() {
                Vec::new()
            } else {
                vec![("X-Emby-Token".to_string(), server.token.trim().to_string())]
            }
        }
        MediaServerType::Plex => {
            if server.token.trim().is_empty() {
                Vec::new()
            } else {
                vec![("X-Plex-Token".to_string(), server.token.trim().to_string())]
            }
        }
        MediaServerType::WebDav => {
            if !server.username.trim().is_empty() {
                let raw = format!("{}:{}", server.username, server.password);
                let enc = STANDARD.encode(raw.as_bytes());
                vec![("Authorization".to_string(), format!("Basic {enc}"))]
            } else if !server.token.trim().is_empty() {
                vec![(
                    "Authorization".to_string(),
                    format!("Bearer {}", server.token.trim()),
                )]
            } else {
                Vec::new()
            }
        }
    }
}

fn jellyfin_auth_header(token: Option<&str>) -> String {
    let base = format!(
        "MediaBrowser Client=\"Quern\", Device=\"Windows\", DeviceId=\"quern-windows-client\", Version=\"{}\"",
        env!("CARGO_PKG_VERSION")
    );
    match token.filter(|t| !t.trim().is_empty()) {
        Some(t) => format!("{base}, Token=\"{t}\""),
        None => base,
    }
}

// =========================================================================
// Pure Parsers (unit-tested with fixtures, zero network)
// =========================================================================

pub fn parse_jellyfin_items_json(root: &Value, server_id: &str) -> Vec<MediaItem> {
    let Some(arr) = root["Items"].as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|obj| parse_jellyfin_single_item(obj, server_id))
        .collect()
}

pub fn parse_jellyfin_single_item(obj: &Value, server_id: &str) -> Option<MediaItem> {
    let raw_id = obj["Id"].as_str()?.trim();
    let name = obj["Name"].as_str()?.trim();
    if raw_id.is_empty() || name.is_empty() {
        return None;
    }
    let media_type = if obj["Type"]
        .as_str()
        .map(|t| t.eq_ignore_ascii_case("Series"))
        .unwrap_or(false)
    {
        "series"
    } else {
        "movie"
    };
    let year = obj["ProductionYear"]
        .as_i64()
        .map(|y| y.to_string())
        .or_else(|| obj["ProductionYear"].as_str().map(|s| s.to_string()));
    let rating = obj["CommunityRating"]
        .as_f64()
        .map(|r| format!("{r:.1}"));
    let genres = obj["Genres"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    Some(MediaItem {
        id: server_item_id(server_id, raw_id),
        media_type: media_type.to_string(),
        title: name.to_string(),
        poster_url: Some(make_scheme_image_url(
            server_id,
            &format!("Items/{raw_id}/Images/Primary"),
        )),
        backdrop_url: Some(make_scheme_image_url(
            server_id,
            &format!("Items/{raw_id}/Images/Backdrop"),
        )),
        logo_url: None,
        year,
        rating,
        description: obj["Overview"].as_str().map(|s| s.to_string()),
        genres,
        imdb_id: obj["ProviderIds"]["Imdb"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        raw_type: None,
    })
}

pub fn parse_jellyfin_episodes_json(root: &Value, server_id: &str) -> Vec<EpisodeItem> {
    let Some(arr) = root["Items"].as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|obj| {
            let ep_id = obj["Id"].as_str()?.trim();
            if ep_id.is_empty() {
                return None;
            }
            Some(EpisodeItem {
                id: server_item_id(server_id, ep_id),
                title: obj["Name"].as_str().unwrap_or("Episode").to_string(),
                season: obj["ParentIndexNumber"].as_u64().unwrap_or(1) as u32,
                episode: obj["IndexNumber"].as_u64().unwrap_or(1) as u32,
                thumbnail: Some(make_scheme_image_url(
                    server_id,
                    &format!("Items/{ep_id}/Images/Primary"),
                )),
                overview: obj["Overview"].as_str().map(|s| s.to_string()),
                released: None,
            })
        })
        .collect()
}

pub fn parse_plex_metadata_array(root: &Value, server_id: &str) -> Vec<MediaItem> {
    let Some(arr) = root["MediaContainer"]["Metadata"].as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|obj| parse_plex_single_item(obj, server_id))
        .collect()
}

pub fn parse_plex_single_item(obj: &Value, server_id: &str) -> Option<MediaItem> {
    let rating_key = obj["ratingKey"].as_str()?.trim();
    let title = obj["title"].as_str()?.trim();
    if rating_key.is_empty() || title.is_empty() {
        return None;
    }
    let media_type = match obj["type"].as_str().unwrap_or("movie") {
        "show" | "season" | "episode" => "series",
        _ => "movie",
    };
    let thumb = obj["thumb"]
        .as_str()
        .map(str::trim)
        .filter(|p| p.starts_with('/'))
        .map(|p| make_scheme_image_url(server_id, p));
    let art = obj["art"]
        .as_str()
        .map(str::trim)
        .filter(|p| p.starts_with('/'))
        .map(|p| make_scheme_image_url(server_id, p));
    let year = obj["year"]
        .as_i64()
        .map(|y| y.to_string())
        .or_else(|| obj["year"].as_str().map(|s| s.to_string()));
    let rating = obj["rating"].as_f64().map(|r| format!("{r:.1}"));

    Some(MediaItem {
        id: server_item_id(server_id, rating_key),
        media_type: media_type.to_string(),
        title: title.to_string(),
        poster_url: thumb.clone(),
        backdrop_url: art.or(thumb),
        logo_url: None,
        year,
        rating,
        description: obj["summary"].as_str().map(|s| s.to_string()),
        genres: Vec::new(),
        imdb_id: None,
        raw_type: None,
    })
}

pub fn parse_plex_episodes_json(root: &Value, server_id: &str) -> Vec<EpisodeItem> {
    let Some(arr) = root["MediaContainer"]["Metadata"].as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|obj| {
            let ep_key = obj["ratingKey"].as_str()?.trim();
            if ep_key.is_empty() {
                return None;
            }
            let thumb = obj["thumb"]
                .as_str()
                .map(str::trim)
                .filter(|p| p.starts_with('/'))
                .map(|p| make_scheme_image_url(server_id, p));
            Some(EpisodeItem {
                id: server_item_id(server_id, ep_key),
                title: obj["title"].as_str().unwrap_or("Episode").to_string(),
                season: obj["parentIndex"].as_u64().unwrap_or(1) as u32,
                episode: obj["index"].as_u64().unwrap_or(1) as u32,
                thumbnail: thumb,
                overview: obj["summary"].as_str().map(|s| s.to_string()),
                released: None,
            })
        })
        .collect()
}

/// Pure-Rust WebDAV PROPFIND XML response parser (no extra crate).
pub fn parse_webdav_propfind_xml(
    xml: &str,
    dir_url: &str,
    server_id: &str,
) -> Vec<WebDavEntry> {
    let Ok(base_uri) = Url::parse(dir_url) else {
        return Vec::new();
    };
    let lower = xml.to_lowercase();
    let mut results = Vec::new();
    let mut pos = 0usize;

    while let Some(resp_rel_start) = find_tag_start(&lower[pos..], "response") {
        let block_start = pos + resp_rel_start;
        let Some(resp_rel_end) = find_tag_end(&lower[block_start..], "response") else {
            break;
        };
        let block_end = block_start + resp_rel_end;
        let block = &xml[block_start..block_end];
        let block_lower = &lower[block_start..block_end];
        pos = block_end;

        let Some(href) = extract_tag_text(block, block_lower, "href") else {
            continue;
        };
        let href_trimmed = href.trim();
        if href_trimmed.is_empty() {
            continue;
        }
        let Ok(resolved) = base_uri.join(href_trimmed) else {
            continue;
        };
        if !is_same_origin(&base_uri, &resolved) {
            continue;
        }
        let resolved_str = resolved.to_string();
        if resolved_str.trim_end_matches('/') == dir_url.trim_end_matches('/') {
            continue;
        }
        let is_dir = has_collection_tag(block_lower) || href_trimmed.ends_with('/');
        let raw_name = resolved_str
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("");
        let decoded_name = urlencoding::decode(raw_name)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_name.to_string());
        if decoded_name.is_empty() {
            continue;
        }
        let is_video = !is_dir && is_video_name(&decoded_name);
        results.push(WebDavEntry {
            name: decoded_name,
            item_id: dav_item_id(server_id, &resolved_str),
            path: resolved.path().to_string(),
            is_directory: is_dir,
            is_video,
        });
    }
    results
}

fn find_tag_start(lower: &str, local_name: &str) -> Option<usize> {
    let mut idx = 0;
    while let Some(lt) = lower[idx..].find('<') {
        let abs = idx + lt;
        let after = &lower[abs + 1..];
        if !after.starts_with('/') && !after.starts_with('!') && !after.starts_with('?') {
            if let Some(gt) = after.find('>') {
                let tag_header = after[..gt].split_whitespace().next().unwrap_or("");
                let local = tag_header.rsplit(':').next().unwrap_or(tag_header);
                if local == local_name {
                    return Some(abs + 1 + gt + 1);
                }
            }
        }
        idx = abs + 1;
    }
    None
}

fn find_tag_end(lower: &str, local_name: &str) -> Option<usize> {
    let mut idx = 0;
    while let Some(lt) = lower[idx..].find("</") {
        let abs = idx + lt;
        let after = &lower[abs + 2..];
        if let Some(gt) = after.find('>') {
            let tag_name = after[..gt].trim();
            let local = tag_name.rsplit(':').next().unwrap_or(tag_name);
            if local == local_name {
                return Some(abs);
            }
        }
        idx = abs + 2;
    }
    None
}

fn extract_tag_text<'a>(orig: &'a str, lower: &str, local_name: &str) -> Option<&'a str> {
    let start = find_tag_start(lower, local_name)?;
    let rel_end = find_tag_end(&lower[start..], local_name)?;
    Some(&orig[start..start + rel_end])
}

fn has_collection_tag(block_lower: &str) -> bool {
    let mut idx = 0;
    while let Some(lt) = block_lower[idx..].find('<') {
        let abs = idx + lt;
        let after = &block_lower[abs + 1..];
        if !after.starts_with('/') {
            if let Some(gt) = after.find('>') {
                let header = after[..gt].trim().trim_end_matches('/').trim();
                let tag = header.split_whitespace().next().unwrap_or("");
                let local = tag.rsplit(':').next().unwrap_or(tag);
                if local == "collection" {
                    return true;
                }
            }
        }
        idx = abs + 1;
    }
    false
}

// =========================================================================
// Image URI Scheme Handler (`quernsrv://img/<serverId>/<path>`)
// =========================================================================

pub fn validate_image_response_meta(content_type: &str, body_len: usize) -> Result<(), u16> {
    let ct = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if !ct.starts_with("image/") {
        return Err(415);
    }
    if body_len > MAX_IMAGE_BYTES {
        return Err(413);
    }
    Ok(())
}

pub async fn fetch_server_image(config_dir: &PathBuf, scheme_url: &str) -> ServerImageResponse {
    let Some((server_id, rel_path)) = parse_scheme_image_url(scheme_url) else {
        return ServerImageResponse {
            status: 404,
            content_type: "text/plain".into(),
            body: b"Not found".to_vec(),
        };
    };
    let servers = load_all_servers(config_dir);
    let Some(server) = servers.into_iter().find(|s| s.id == server_id) else {
        return ServerImageResponse {
            status: 404,
            content_type: "text/plain".into(),
            body: b"Unknown server".to_vec(),
        };
    };

    let base = server.base_url.trim_end_matches('/');
    let target_str = format!("{base}{rel_path}");
    let Ok(target_url) = validate_same_origin_url(&server.base_url, &target_str) else {
        return ServerImageResponse {
            status: 404,
            content_type: "text/plain".into(),
            body: b"Invalid origin".to_vec(),
        };
    };
    let Ok(client) = client_for_origin(&server.base_url) else {
        return ServerImageResponse {
            status: 502,
            content_type: "text/plain".into(),
            body: b"Client error".to_vec(),
        };
    };

    let mut req = client.get(target_url);
    for (k, v) in auth_headers_for_server(&server) {
        req = req.header(k, v);
    }
    let Ok(resp) = req.send().await else {
        return ServerImageResponse {
            status: 502,
            content_type: "text/plain".into(),
            body: b"Upstream unreachable".to_vec(),
        };
    };
    if !resp.status().is_success() {
        return ServerImageResponse {
            status: 404,
            content_type: "text/plain".into(),
            body: b"Upstream image error".to_vec(),
        };
    }
    let ct = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if let Some(len) = resp.content_length() {
        if (len as usize) > MAX_IMAGE_BYTES {
            return ServerImageResponse {
                status: 413,
                content_type: "text/plain".into(),
                body: b"Image too large".to_vec(),
            };
        }
    }
    let Ok(bytes) = resp.bytes().await else {
        return ServerImageResponse {
            status: 502,
            content_type: "text/plain".into(),
            body: b"Read error".to_vec(),
        };
    };
    if let Err(code) = validate_image_response_meta(&ct, bytes.len()) {
        return ServerImageResponse {
            status: code,
            content_type: "text/plain".into(),
            body: b"Rejected image".to_vec(),
        };
    }
    ServerImageResponse {
        status: 200,
        content_type: ct,
        body: bytes.to_vec(),
    }
}

// =========================================================================
// Network Operations (1:1 port of Android Jellyfin/Emby, Plex, WebDAV)
// =========================================================================

async fn fetch_jellyfin_first_user_id(
    client: &Client,
    base: &str,
    token: &str,
) -> Option<String> {
    let resp = client
        .get(format!("{base}/Users"))
        .header("X-Emby-Token", token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let arr: Value = resp.json().await.ok()?;
    arr.as_array()?
        .first()?
        .get("Id")?
        .as_str()
        .map(|s| s.to_string())
}

pub async fn test_connection_config(
    config_dir: &PathBuf,
    input: &MediaServerConfig,
) -> (bool, String, Option<String>, Option<String>) {
    let base = input.base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return (false, "Server URL is required".to_string(), None, None);
    }
    let client = match client_for_origin(&base) {
        Ok(c) => c,
        Err(e) => return (false, e, None, None),
    };
    let extras = [input.token.as_str(), input.password.as_str()];

    match input.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            if input.token.trim().is_empty() && !input.username.trim().is_empty() {
                let res = client
                    .post(format!("{base}/Users/AuthenticateByName"))
                    .header("X-Emby-Authorization", jellyfin_auth_header(None))
                    .json(&json!({ "Username": input.username, "Pw": input.password }))
                    .send()
                    .await;
                match res {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(root) = resp.json::<Value>().await {
                            let tok = root["AccessToken"].as_str().unwrap_or_default().to_string();
                            let uid = root["User"]["Id"].as_str().unwrap_or_default().to_string();
                            let label = if input.name.trim().is_empty() {
                                input.server_type.display_name()
                            } else {
                                input.name.trim()
                            };
                            return (true, format!("Connected to {label}"), Some(uid), Some(tok));
                        }
                        (false, "Invalid authentication response".to_string(), None, None)
                    }
                    Ok(resp) => (
                        false,
                        format!("Login failed (HTTP {})", resp.status().as_u16()),
                        None,
                        None,
                    ),
                    Err(e) => (
                        false,
                        scrub_with_all(config_dir, &extras, &format!("Connection failed: {e}")),
                        None,
                        None,
                    ),
                }
            } else {
                let res = client
                    .get(format!("{base}/System/Info"))
                    .header("X-Emby-Token", input.token.trim())
                    .send()
                    .await;
                match res {
                    Ok(resp) if resp.status().is_success() => {
                        let info = resp.json::<Value>().await.unwrap_or(Value::Null);
                        let srv_name = info["ServerName"]
                            .as_str()
                            .unwrap_or(input.server_type.display_name());
                        let uid = if input.user_id.trim().is_empty() {
                            fetch_jellyfin_first_user_id(&client, &base, input.token.trim())
                                .await
                                .unwrap_or_default()
                        } else {
                            input.user_id.clone()
                        };
                        (true, format!("Connected to {srv_name}"), Some(uid), None)
                    }
                    Ok(resp) => (
                        false,
                        format!(
                            "HTTP {}: Check server URL & API key",
                            resp.status().as_u16()
                        ),
                        None,
                        None,
                    ),
                    Err(e) => (
                        false,
                        scrub_with_all(config_dir, &extras, &format!("Connection failed: {e}")),
                        None,
                        None,
                    ),
                }
            }
        }
        MediaServerType::Plex => {
            if input.token.trim().is_empty() {
                return (
                    false,
                    "Server URL and X-Plex-Token are required".to_string(),
                    None,
                    None,
                );
            }
            let res = client
                .get(format!("{base}/"))
                .header("X-Plex-Token", input.token.trim())
                .header("Accept", "application/json")
                .send()
                .await;
            match res {
                Ok(resp) if resp.status().is_success() => {
                    let root = resp.json::<Value>().await.unwrap_or(Value::Null);
                    let friendly = root["MediaContainer"]["friendlyName"]
                        .as_str()
                        .unwrap_or(&input.name);
                    (true, format!("Connected to Plex: {friendly}"), None, None)
                }
                Ok(resp) => (
                    false,
                    format!("HTTP {}: Check Plex URL & Token", resp.status().as_u16()),
                    None,
                    None,
                ),
                Err(e) => (
                    false,
                    scrub_with_all(config_dir, &extras, &format!("Connection failed: {e}")),
                    None,
                    None,
                ),
            }
        }
        MediaServerType::WebDav => match list_webdav_directory_with_client(&client, input, &base).await {
            Ok(entries) => (
                true,
                format!("Connected · Found {} entries", entries.len()),
                None,
                None,
            ),
            Err(first_err) => {
                let mut req = client.head(&base);
                for (k, v) in auth_headers_for_server(input) {
                    req = req.header(k, v);
                }
                match req.send().await {
                    Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 405 => (
                        true,
                        format!("Connected to HTTP server (HTTP {})", resp.status().as_u16()),
                        None,
                        None,
                    ),
                    Ok(resp) => (
                        false,
                        format!("HTTP {}: Check URL & credentials", resp.status().as_u16()),
                        None,
                        None,
                    ),
                    Err(_) => (
                        false,
                        scrub_with_all(config_dir, &extras, &first_err),
                        None,
                        None,
                    ),
                }
            }
        },
    }
}

async fn list_webdav_directory_with_client(
    client: &Client,
    server: &MediaServerConfig,
    dir_url: &str,
) -> Result<Vec<WebDavEntry>, String> {
    let normalized = if dir_url.ends_with('/') {
        dir_url.to_string()
    } else {
        format!("{dir_url}/")
    };
    let target = validate_same_origin_url(&server.base_url, &normalized)?;
    let propfind_method = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;
    let body = r#"<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:resourcetype/></D:prop></D:propfind>"#;

    let mut req = client
        .request(propfind_method, target)
        .header("Depth", "1")
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(body);
    for (k, v) in auth_headers_for_server(server) {
        req = req.header(k, v);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("WebDAV request failed: {e}"))?;
    let code = resp.status().as_u16();
    if !resp.status().is_success() && code != 207 {
        return Err(format!("WebDAV PROPFIND failed: HTTP {code}"));
    }
    let xml = resp.text().await.unwrap_or_default();
    Ok(parse_webdav_propfind_xml(&xml, &normalized, &server.id))
}

pub async fn browse_webdav(
    config_dir: &PathBuf,
    server_id: &str,
    sub_path: Option<&str>,
) -> Result<Vec<WebDavEntry>, String> {
    let server = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.id == server_id && s.server_type == MediaServerType::WebDav)
        .ok_or_else(|| "WebDAV server not found".to_string())?;
    let client = client_for_origin(&server.base_url)?;
    let target = match sub_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => {
            let base = parse_server_origin(&server.base_url)?;
            base.join(p).map_err(|_| "Invalid directory path".to_string())?.to_string()
        }
        None => server.base_url.clone(),
    };
    list_webdav_directory_with_client(&client, &server, &target)
        .await
        .map_err(|e| scrub_with_all(config_dir, &[], &e))
}

pub async fn fetch_catalog_row_for_server(server: &MediaServerConfig) -> Option<CatalogRow> {
    if !server.enabled {
        return None;
    }
    let base = server.base_url.trim().trim_end_matches('/');
    let client = client_for_origin(base).ok()?;

    match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            let tok = server.token.trim();
            if tok.is_empty() {
                return None;
            }
            let uid = if server.user_id.trim().is_empty() {
                fetch_jellyfin_first_user_id(&client, base, tok).await?
            } else {
                server.user_id.clone()
            };
            let url = format!(
                "{base}/Users/{uid}/Items?IncludeItemTypes=Movie,Series&Recursive=true&SortBy=DateCreated&SortOrder=Descending&Limit=25&Fields=Overview,ProviderIds,Genres"
            );
            let resp = client
                .get(&url)
                .header("X-Emby-Token", tok)
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let items = parse_jellyfin_items_json(&root, &server.id);
            if items.is_empty() {
                return None;
            }
            Some(CatalogRow {
                row_id: server_row_id(server),
                title: format!("{} · Recently Added", server.name),
                addon_name: server.server_type.display_name().to_string(),
                media_type: "mixed".to_string(),
                items,
            })
        }
        MediaServerType::Plex => {
            let tok = server.token.trim();
            if tok.is_empty() {
                return None;
            }
            let resp = client
                .get(format!("{base}/library/recentlyAdded"))
                .header("X-Plex-Token", tok)
                .header("Accept", "application/json")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let items = parse_plex_metadata_array(&root, &server.id);
            if items.is_empty() {
                return None;
            }
            Some(CatalogRow {
                row_id: server_row_id(server),
                title: format!("{} · Recently Added", server.name),
                addon_name: "Plex".to_string(),
                media_type: "mixed".to_string(),
                items,
            })
        }
        MediaServerType::WebDav => {
            let entries = list_webdav_directory_with_client(&client, server, base)
                .await
                .ok()?;
            let items: Vec<MediaItem> = entries
                .into_iter()
                .filter(|e| e.is_video)
                .map(|e| MediaItem {
                    id: e.item_id,
                    media_type: "movie".to_string(),
                    title: clean_media_title(&e.name),
                    poster_url: None,
                    backdrop_url: None,
                    logo_url: None,
                    year: None,
                    rating: None,
                    description: Some(server.name.clone()),
                    genres: vec!["WebDAV".to_string()],
                    imdb_id: None,
                    raw_type: None,
                })
                .collect();
            if items.is_empty() {
                return None;
            }
            Some(CatalogRow {
                row_id: server_row_id(server),
                title: format!("{} · Cloud Files", server.name),
                addon_name: "WebDAV".to_string(),
                media_type: "movie".to_string(),
                items,
            })
        }
    }
}

pub fn planned_server_row_keys(config_dir: &PathBuf) -> Vec<String> {
    load_all_servers(config_dir)
        .iter()
        .filter(|s| s.enabled)
        .map(server_row_id)
        .collect()
}

pub async fn fetch_server_row_by_key(config_dir: &PathBuf, key: &str) -> Option<CatalogRow> {
    let srv = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.enabled && server_row_id(s) == key)?;
    fetch_catalog_row_for_server(&srv).await
}

pub async fn fetch_all_server_catalog_rows(config_dir: &PathBuf) -> Vec<CatalogRow> {
    let servers: Vec<MediaServerConfig> = load_all_servers(config_dir)
        .into_iter()
        .filter(|s| s.enabled)
        .collect();
    if servers.is_empty() {
        return Vec::new();
    }
    let futs = servers.iter().map(fetch_catalog_row_for_server);
    join_all(futs).await.into_iter().flatten().collect()
}

pub fn list_searchable_servers(config_dir: &PathBuf) -> Vec<(String, String)> {
    load_all_servers(config_dir)
        .into_iter()
        .filter(|s| {
            s.enabled
                && !s.token.trim().is_empty()
                && matches!(
                    s.server_type,
                    MediaServerType::Jellyfin | MediaServerType::Emby | MediaServerType::Plex
                )
        })
        .map(|s| (s.id, s.name))
        .collect()
}

pub async fn search_single_server(
    config_dir: &PathBuf,
    server_id: &str,
    query: &str,
) -> Result<Vec<MediaItem>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let srv = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.id == server_id && s.enabled)
        .ok_or_else(|| "Server not found".to_string())?;
    if !matches!(
        srv.server_type,
        MediaServerType::Jellyfin | MediaServerType::Emby | MediaServerType::Plex
    ) {
        return Ok(Vec::new());
    }
    let base = srv.base_url.trim().trim_end_matches('/');
    let client = client_for_origin(base).map_err(|_| "Invalid server origin".to_string())?;
    let tok = srv.token.trim();
    if tok.is_empty() {
        return Err("Server token missing".to_string());
    }
    let enc = urlencoding::encode(q).into_owned();
    let fut = async {
        match srv.server_type {
            MediaServerType::Jellyfin | MediaServerType::Emby => {
                let uid = if srv.user_id.trim().is_empty() {
                    fetch_jellyfin_first_user_id(&client, base, tok)
                        .await
                        .ok_or_else(|| "Server user lookup failed".to_string())?
                } else {
                    srv.user_id.clone()
                };
                let url = format!(
                    "{base}/Users/{uid}/Items?SearchTerm={enc}&IncludeItemTypes=Movie,Series&Recursive=true&Limit=20&Fields=Overview,ProviderIds"
                );
                let resp = client
                    .get(&url)
                    .header("X-Emby-Token", tok)
                    .send()
                    .await
                    .map_err(|e| scrub_secret(&format!("Server search failed: {e}"), tok))?;
                if !resp.status().is_success() {
                    return Err(format!("HTTP {}", resp.status().as_u16()));
                }
                let v = resp
                    .json::<Value>()
                    .await
                    .map_err(|e| scrub_secret(&format!("Server JSON error: {e}"), tok))?;
                Ok(parse_jellyfin_items_json(&v, &srv.id))
            }
            MediaServerType::Plex => {
                let url = format!("{base}/search?query={enc}");
                let resp = client
                    .get(&url)
                    .header("X-Plex-Token", tok)
                    .header("Accept", "application/json")
                    .send()
                    .await
                    .map_err(|e| scrub_secret(&format!("Server search failed: {e}"), tok))?;
                if !resp.status().is_success() {
                    return Err(format!("HTTP {}", resp.status().as_u16()));
                }
                let v = resp
                    .json::<Value>()
                    .await
                    .map_err(|e| scrub_secret(&format!("Server JSON error: {e}"), tok))?;
                Ok(parse_plex_metadata_array(&v, &srv.id))
            }
            MediaServerType::WebDav => Ok(Vec::new()),
        }
    };
    tokio::time::timeout(Duration::from_secs(10), fut)
        .await
        .map_err(|_| "Server search timeout".to_string())?
}

pub async fn search_all_servers(config_dir: &PathBuf, query: &str) -> Vec<MediaItem> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let servers: Vec<MediaServerConfig> = load_all_servers(config_dir)
        .into_iter()
        .filter(|s| {
            s.enabled
                && matches!(
                    s.server_type,
                    MediaServerType::Jellyfin | MediaServerType::Emby | MediaServerType::Plex
                )
        })
        .collect();
    if servers.is_empty() {
        return Vec::new();
    }
    let encoded = urlencoding::encode(q).into_owned();
    let futs = servers.into_iter().map(|srv| {
        let enc = encoded.clone();
        async move {
            let base = srv.base_url.trim().trim_end_matches('/');
            let Ok(client) = client_for_origin(base) else {
                return Vec::new();
            };
            let tok = srv.token.trim();
            if tok.is_empty() {
                return Vec::new();
            }
            match srv.server_type {
                MediaServerType::Jellyfin | MediaServerType::Emby => {
                    let uid = if srv.user_id.trim().is_empty() {
                        match fetch_jellyfin_first_user_id(&client, base, tok).await {
                            Some(u) => u,
                            None => return Vec::new(),
                        }
                    } else {
                        srv.user_id.clone()
                    };
                    let url = format!(
                        "{base}/Users/{uid}/Items?SearchTerm={enc}&IncludeItemTypes=Movie,Series&Recursive=true&Limit=20&Fields=Overview,ProviderIds"
                    );
                    let Ok(resp) = client.get(&url).header("X-Emby-Token", tok).send().await else {
                        return Vec::new();
                    };
                    if !resp.status().is_success() {
                        return Vec::new();
                    }
                    resp.json::<Value>()
                        .await
                        .map(|v| parse_jellyfin_items_json(&v, &srv.id))
                        .unwrap_or_default()
                }
                MediaServerType::Plex => {
                    let url = format!("{base}/search?query={enc}");
                    let Ok(resp) = client
                        .get(&url)
                        .header("X-Plex-Token", tok)
                        .header("Accept", "application/json")
                        .send()
                        .await
                    else {
                        return Vec::new();
                    };
                    if !resp.status().is_success() {
                        return Vec::new();
                    }
                    resp.json::<Value>()
                        .await
                        .map(|v| parse_plex_metadata_array(&v, &srv.id))
                        .unwrap_or_default()
                }
                MediaServerType::WebDav => Vec::new(),
            }
        }
    });
    join_all(futs).await.into_iter().flatten().collect()
}

pub async fn get_server_item_detail(
    config_dir: &PathBuf,
    item_id: &str,
) -> Result<MediaDetail, String> {
    if let Some((server_id, full_url)) = decode_dav_url(item_id) {
        let server = load_all_servers(config_dir)
            .into_iter()
            .find(|s| s.id == server_id)
            .ok_or_else(|| "Media server not found".to_string())?;
        let raw_name = full_url.rsplit('/').next().unwrap_or("WebDAV File");
        let name = urlencoding::decode(raw_name)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_name.to_string());
        return Ok(MediaDetail {
            id: item_id.to_string(),
            media_type: "movie".to_string(),
            title: clean_media_title(&name),
            poster_url: None,
            backdrop_url: None,
            logo_url: None,
            year: None,
            rating: None,
            runtime: None,
            description: Some(format!("{} · Direct WebDAV Stream", server.name)),
            genres: vec!["WebDAV".to_string()],
            cast: Vec::new(),
            trailer_url: None,
            imdb_id: None,
            raw_type: None,
            episodes: Vec::new(),
        });
    }

    let (server_id, raw_id) =
        parse_srv_item_id(item_id).ok_or_else(|| "Invalid server item id".to_string())?;
    let server = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or_else(|| "Media server not found".to_string())?;
    let base = server.base_url.trim().trim_end_matches('/');
    let client = client_for_origin(base)?;
    let tok = server.token.trim();

    match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            let uid = if server.user_id.trim().is_empty() {
                fetch_jellyfin_first_user_id(&client, base, tok)
                    .await
                    .ok_or_else(|| "Could not resolve Jellyfin/Emby user".to_string())?
            } else {
                server.user_id.clone()
            };
            let resp = client
                .get(format!("{base}/Users/{uid}/Items/{raw_id}"))
                .header("X-Emby-Token", tok)
                .send()
                .await
                .map_err(|e| scrub_with_all(config_dir, &[], &format!("Server error: {e}")))?;
            if !resp.status().is_success() {
                return Err(format!("Server HTTP {}", resp.status().as_u16()));
            }
            let obj: Value = resp.json().await.map_err(|e| e.to_string())?;
            let item = parse_jellyfin_single_item(&obj, &server.id)
                .ok_or_else(|| "Invalid server item".to_string())?;
            let episodes = if item.media_type == "series" {
                match client
                    .get(format!("{base}/Shows/{raw_id}/Episodes?UserId={uid}&Fields=Overview"))
                    .header("X-Emby-Token", tok)
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_jellyfin_episodes_json(&v, &server.id))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };
            Ok(MediaDetail {
                id: item.id,
                media_type: item.media_type,
                title: item.title,
                poster_url: item.poster_url,
                backdrop_url: item.backdrop_url,
                logo_url: None,
                year: item.year,
                rating: item.rating,
                runtime: None,
                description: item.description,
                genres: item.genres,
                cast: Vec::new(),
                trailer_url: None,
                imdb_id: item.imdb_id.clone(),
                raw_type: None,
                episodes,
            })
        }
        MediaServerType::Plex => {
            let resp = client
                .get(format!("{base}/library/metadata/{raw_id}"))
                .header("X-Plex-Token", tok)
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| scrub_with_all(config_dir, &[], &format!("Server error: {e}")))?;
            if !resp.status().is_success() {
                return Err(format!("Server HTTP {}", resp.status().as_u16()));
            }
            let root: Value = resp.json().await.map_err(|e| e.to_string())?;
            let meta = root["MediaContainer"]["Metadata"]
                .as_array()
                .and_then(|a| a.first())
                .ok_or_else(|| "Plex metadata missing".to_string())?;
            let item = parse_plex_single_item(meta, &server.id)
                .ok_or_else(|| "Invalid Plex item".to_string())?;
            let episodes = if item.media_type == "series" {
                match client
                    .get(format!("{base}/library/metadata/{raw_id}/allLeaves"))
                    .header("X-Plex-Token", tok)
                    .header("Accept", "application/json")
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r
                        .json::<Value>()
                        .await
                        .map(|v| parse_plex_episodes_json(&v, &server.id))
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };
            Ok(MediaDetail {
                id: item.id,
                media_type: item.media_type,
                title: item.title,
                poster_url: item.poster_url,
                backdrop_url: item.backdrop_url,
                logo_url: None,
                year: item.year,
                rating: item.rating,
                runtime: None,
                description: item.description,
                genres: item.genres,
                cast: Vec::new(),
                trailer_url: None,
                imdb_id: None,
                raw_type: None,
                episodes,
            })
        }
        MediaServerType::WebDav => Err("Use dav: id for WebDAV items".to_string()),
    }
}

/// Returns non-secret stream descriptors for the frontend (`url` is NEVER exposed — it uses
/// `quern-server://<serverId>/<variant>/<itemId>` reference that Rust resolves directly into mpv).
pub async fn get_server_streams(config_dir: &PathBuf, item_id: &str) -> Vec<StreamSource> {
    if let Some((server_id, full_url)) = decode_dav_url(item_id) {
        let Some(server) = load_all_servers(config_dir)
            .into_iter()
            .find(|s| s.id == server_id)
        else {
            return Vec::new();
        };
        let fname = full_url.rsplit('/').next().unwrap_or("WebDAV Stream");
        return vec![StreamSource {
            addon_id: format!("server:{server_id}"),
            addon_name: server.name.clone(),
            title: format!("{} · Direct WebDAV Stream", server.name),
            description: "Authenticated direct stream (embedded mpv only)".to_string(),
            url: Some(format!("quern-server://{server_id}/dav/{item_id}")),
            info_hash: None,
            file_idx: None,
            filename: Some(fname.to_string()),
            size_label: None,
            quality_badge: Some("WebDAV".to_string()),
        }];
    }

    let Some((server_id, raw_id)) = parse_srv_item_id(item_id) else {
        return Vec::new();
    };
    let Some(server) = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.id == server_id)
    else {
        return Vec::new();
    };

    match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => vec![
            StreamSource {
                addon_id: format!("server:{server_id}"),
                addon_name: server.name.clone(),
                title: format!("{} · Direct Play (Original Quality)", server.name),
                description: "Zero-transcode direct stream from your server".to_string(),
                url: Some(format!("quern-server://{server_id}/direct/{raw_id}")),
                info_hash: None,
                file_idx: None,
                filename: None,
                size_label: None,
                quality_badge: Some("Direct".to_string()),
            },
            StreamSource {
                addon_id: format!("server:{server_id}"),
                addon_name: server.name.clone(),
                title: format!("{} · Adaptive HLS", server.name),
                description: "Adaptive bitrate stream from your server".to_string(),
                url: Some(format!("quern-server://{server_id}/hls/{raw_id}")),
                info_hash: None,
                file_idx: None,
                filename: None,
                size_label: None,
                quality_badge: Some("HLS".to_string()),
            },
        ],
        MediaServerType::Plex => {
            let base = server.base_url.trim().trim_end_matches('/');
            let Ok(client) = client_for_origin(base) else {
                return Vec::new();
            };
            let Ok(resp) = client
                .get(format!("{base}/library/metadata/{raw_id}"))
                .header("X-Plex-Token", server.token.trim())
                .header("Accept", "application/json")
                .send()
                .await
            else {
                return Vec::new();
            };
            if !resp.status().is_success() {
                return Vec::new();
            }
            let Ok(root) = resp.json::<Value>().await else {
                return Vec::new();
            };
            let Some(media_arr) = root["MediaContainer"]["Metadata"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|m| m["Media"].as_array())
            else {
                return Vec::new();
            };
            media_arr
                .iter()
                .enumerate()
                .filter_map(|(idx, m)| {
                    let _part = m["Part"].as_array()?.first()?.get("key")?.as_str()?;
                    let res = m["videoResolution"].as_str().map(|s| s.to_uppercase());
                    Some(StreamSource {
                        addon_id: format!("server:{server_id}"),
                        addon_name: server.name.clone(),
                        title: format!(
                            "{} · Direct Stream {}",
                            server.name,
                            res.as_deref().unwrap_or("")
                        )
                        .trim()
                        .to_string(),
                        description: "Original Plex media file".to_string(),
                        url: Some(format!("quern-server://{server_id}/plex_{idx}/{raw_id}")),
                        info_hash: None,
                        file_idx: None,
                        filename: None,
                        size_label: None,
                        quality_badge: res.or_else(|| Some("Plex".to_string())),
                    })
                })
                .collect()
        }
        MediaServerType::WebDav => Vec::new(),
    }
}

/// Resolves a `quern-server://<serverId>/<variant>/<ref>` reference strictly inside Rust
/// into `(actual_http_url, mpv_http_header_fields)` so tokens NEVER touch the URL query or JS!
pub async fn resolve_server_stream_for_mpv(
    config_dir: &PathBuf,
    server_ref: &str,
) -> Result<(String, Vec<String>), String> {
    let rest = server_ref
        .strip_prefix("quern-server://")
        .ok_or_else(|| "Not a server stream reference".to_string())?;
    let mut parts = rest.splitn(3, '/');
    let server_id = parts.next().ok_or("Missing server id")?;
    let variant = parts.next().ok_or("Missing stream variant")?;
    let item_ref = parts.next().ok_or("Missing item ref")?;

    let server = load_all_servers(config_dir)
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or_else(|| "Media server not found".to_string())?;
    let base = server.base_url.trim().trim_end_matches('/');

    let headers: Vec<String> = auth_headers_for_server(&server)
        .into_iter()
        .filter(|(k, v)| !k.contains('\r') && !k.contains('\n') && !v.contains('\r') && !v.contains('\n'))
        .map(|(k, v)| format!("{k}: {v}"))
        .collect();

    let url = match server.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            if variant == "hls" {
                format!("{base}/Videos/{item_ref}/master.m3u8?MediaSourceId={item_ref}")
            } else {
                format!("{base}/Videos/{item_ref}/stream?static=true")
            }
        }
        MediaServerType::Plex => {
            let idx: usize = variant
                .strip_prefix("plex_")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let client = client_for_origin(base)?;
            let resp = client
                .get(format!("{base}/library/metadata/{item_ref}"))
                .header("X-Plex-Token", server.token.trim())
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| scrub_with_all(config_dir, &[], &format!("Plex error: {e}")))?;
            if !resp.status().is_success() {
                return Err(format!("Plex HTTP {}", resp.status().as_u16()));
            }
            let root: Value = resp.json().await.map_err(|e| e.to_string())?;
            let part_key = root["MediaContainer"]["Metadata"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|m| m["Media"].as_array())
                .and_then(|arr| arr.get(idx).or_else(|| arr.first()))
                .and_then(|m| m["Part"].as_array())
                .and_then(|p| p.first())
                .and_then(|p| p["key"].as_str())
                .ok_or_else(|| "Plex media part not found".to_string())?;
            format!("{base}{part_key}")
        }
        MediaServerType::WebDav => {
            let (_, full_url) =
                decode_dav_url(item_ref).ok_or_else(|| "Invalid WebDAV item id".to_string())?;
            full_url
        }
    };

    let validated = validate_same_origin_url(&server.base_url, &url)?;
    Ok((validated.to_string(), headers))
}

#[cfg(test)]
mod server_tests {
    use super::*;

    #[test]
    fn parses_jellyfin_items_and_episodes_with_scheme_art_and_android_ids() {
        let items_fixture = json!({
            "Items": [
                {
                    "Id": "item42",
                    "Name": "Demo Movie",
                    "Type": "Movie",
                    "ProductionYear": 2024,
                    "CommunityRating": 7.85,
                    "Overview": "Sample overview",
                    "Genres": ["Sci-Fi"]
                },
                {
                    "Id": "show99",
                    "Name": "Demo Show",
                    "Type": "Series",
                    "ProductionYear": 2023
                }
            ]
        });
        let items = parse_jellyfin_items_json(&items_fixture, "srv-1");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "srv:srv-1:item42");
        assert_eq!(items[0].media_type, "movie");
        assert_eq!(
            items[0].poster_url.as_deref(),
            Some("quernsrv://img/srv-1/Items/item42/Images/Primary")
        );
        assert!(!items[0].poster_url.as_deref().unwrap().contains("api_key"));
        assert_eq!(items[1].id, "srv:srv-1:show99");
        assert_eq!(items[1].media_type, "series");

        let ep_fixture = json!({
            "Items": [{
                "Id": "ep101",
                "Name": "Pilot",
                "ParentIndexNumber": 1,
                "IndexNumber": 1,
                "Overview": "First episode"
            }]
        });
        let eps = parse_jellyfin_episodes_json(&ep_fixture, "srv-1");
        assert_eq!(eps.len(), 1);
        assert_eq!(eps[0].id, "srv:srv-1:ep101");
        assert_eq!(eps[0].season, 1);
        assert_eq!(eps[0].episode, 1);
        assert_eq!(
            eps[0].thumbnail.as_deref(),
            Some("quernsrv://img/srv-1/Items/ep101/Images/Primary")
        );
    }

    #[test]
    fn parses_plex_media_container_and_episodes_without_token_urls() {
        let fixture = json!({
            "MediaContainer": {
                "Metadata": [{
                    "ratingKey": "551",
                    "title": "Demo Plex Show",
                    "type": "show",
                    "year": 2022,
                    "rating": 8.4,
                    "thumb": "/library/metadata/551/thumb/123",
                    "art": "/library/metadata/551/art/456"
                }]
            }
        });
        let items = parse_plex_metadata_array(&fixture, "plex-1");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "srv:plex-1:551");
        assert_eq!(items[0].media_type, "series");
        assert_eq!(
            items[0].poster_url.as_deref(),
            Some("quernsrv://img/plex-1/library/metadata/551/thumb/123")
        );
        assert_eq!(
            items[0].backdrop_url.as_deref(),
            Some("quernsrv://img/plex-1/library/metadata/551/art/456")
        );
    }

    #[test]
    fn parses_webdav_propfind_xml_and_row_keys() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/media/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/media/Movies/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/media/Demo.Clip.2024.mkv</D:href>
            <D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat>
          </D:response>
        </D:multistatus>"#;

        let entries = parse_webdav_propfind_xml(xml, "http://192.168.1.10:8080/media/", "dav-1");
        assert_eq!(entries.len(), 2);
        assert!(entries[0].is_directory);
        assert_eq!(entries[0].name, "Movies");
        assert!(!entries[1].is_directory);
        assert!(entries[1].is_video);
        assert!(entries[1].item_id.starts_with("dav:dav-1:"));
        let (sid, decoded) = decode_dav_url(&entries[1].item_id).unwrap();
        assert_eq!(sid, "dav-1");
        assert_eq!(decoded, "http://192.168.1.10:8080/media/Demo.Clip.2024.mkv");

        // Verify row keys match Android exactly
        let jf = MediaServerConfig {
            id: "s1".into(),
            name: "JF".into(),
            server_type: MediaServerType::Jellyfin,
            base_url: "http://192.168.1.10:8096".into(),
            username: "demo".into(),
            user_id: "u1".into(),
            password: String::new(),
            token: String::new(),
            enabled: true,
        };
        assert_eq!(server_row_id(&jf), "server_s1_latest");
        let px = MediaServerConfig { server_type: MediaServerType::Plex, ..jf.clone() };
        assert_eq!(server_row_id(&px), "server_s1_recent");
        let wd = MediaServerConfig { server_type: MediaServerType::WebDav, ..jf };
        assert_eq!(server_row_id(&wd), "server_s1_files");
    }

    #[test]
    fn origin_guard_rejects_different_host_port_scheme_and_scrubber_redacts() {
        let base = "http://192.168.1.10:8096";
        assert!(validate_same_origin_url(base, "http://192.168.1.10:8096/Items/1").is_ok());
        assert!(validate_same_origin_url(base, "http://192.168.1.11:8096/Items/1").is_err());
        assert!(validate_same_origin_url(base, "http://192.168.1.10:8097/Items/1").is_err());
        assert!(validate_same_origin_url(base, "https://192.168.1.10:8096/Items/1").is_err());

        let tok = "tok_secret+abc/123";
        let pw = "pw_secret_999";
        let raw_err = format!(
            "Failed with token={tok} enc={} pw={pw}",
            urlencoding::encode(tok)
        );
        let scrubbed = scrub_server_error(&raw_err, &[tok, pw]);
        assert!(!scrubbed.contains(tok));
        assert!(!scrubbed.contains(pw));
        assert!(!scrubbed.contains(urlencoding::encode(tok).as_ref()));
    }

    #[tokio::test]
    async fn image_scheme_rejects_unknown_server_non_image_and_oversized() {
        let dir = std::env::temp_dir().join(format!("quern_srv_img_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let resp_404 = fetch_server_image(&dir, "quernsrv://img/unknown/Items/1/Images/Primary").await;
        assert_eq!(resp_404.status, 404);

        assert_eq!(validate_image_response_meta("text/html", 100), Err(415));
        assert_eq!(validate_image_response_meta("image/jpeg", MAX_IMAGE_BYTES + 1), Err(413));
        assert_eq!(validate_image_response_meta("image/png; charset=binary", 1024), Ok(()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dpapi_round_trip_for_servers_list() {
        let dir = std::env::temp_dir().join(format!("quern_srv_dpapi_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let list = vec![MediaServerConfig {
            id: "uuid-1".into(),
            name: "Home Jellyfin".into(),
            server_type: MediaServerType::Jellyfin,
            base_url: "http://192.168.1.10:8096".into(),
            username: "demo".into(),
            user_id: "u1".into(),
            password: "demo_password".into(),
            token: "demo_token_xyz".into(),
            enabled: true,
        }];
        save_all_servers(&dir, &list).unwrap();
        let raw = fs::read_to_string(servers_file_path(&dir)).unwrap();
        assert!(raw.starts_with("dpapi-v1."));
        assert!(!raw.contains("demo_token_xyz"));
        assert!(!raw.contains("demo_password"));

        let loaded = load_all_servers(&dir);
        assert_eq!(loaded, list);
        clear_all_servers(&dir);
        assert!(load_all_servers(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
