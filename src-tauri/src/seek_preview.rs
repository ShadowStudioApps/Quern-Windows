use crate::mpv_player::find_bundled_mpv;
use crate::servers::{load_all_servers, MediaServerConfig, MediaServerType};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{redirect, Client, Url};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::AppHandle;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub const MIN_BUFFER_AHEAD_MS: i64 = 10_000;
pub const MAX_CONSECUTIVE_FAILURES: u32 = 3;
pub const THUMB_WIDTH: i32 = 320;
pub const THUMB_HEIGHT: i32 = 180;
const FIRST_TIMEOUT_MS: u64 = 6_000;
const SUBSEQUENT_TIMEOUT_MS: u64 = 4_000;
const MAX_FRAME_BYTES: usize = 512 * 1024;
const MAX_SHEET_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrickplaySpec {
    pub width: i32,
    pub height: i32,
    pub tile_width: i32,
    pub tile_height: i32,
    pub interval_ms: i64,
    pub thumbnail_count: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrickplayTileCrop {
    pub sheet_index: i32,
    pub src_left: i32,
    pub src_top: i32,
    pub src_width: i32,
    pub src_height: i32,
    pub sheet_cols: i32,
    pub sheet_rows: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BifFrameRange {
    pub offset_bytes: u64,
    pub length_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeekPreviewFrameResult {
    pub data_url: String,
    pub crop: Option<TrickplayTileCrop>,
}

/// Playback protection gate: allow thumbnail reads only when paused or >= 10 s buffered ahead.
pub fn should_allow_network_read(is_playing: bool, buffered_ahead_ms: i64) -> bool {
    !is_playing || buffered_ahead_ms >= MIN_BUFFER_AHEAD_MS
}

pub fn is_dolby_vision_profile5(codec: Option<&str>) -> bool {
    let c = codec.unwrap_or("").to_ascii_lowercase();
    c.contains("dvhe.05")
        || c.contains("dvh1.05")
        || (c.contains("dolby") && (c.contains("profile 5") || c.contains("p5")))
}

/// Exact port of Android `SeekPreviewPolicy.resolveTrickplayTile`.
pub fn resolve_trickplay_tile(spec: &TrickplaySpec, position_ms: i64) -> Option<TrickplayTileCrop> {
    if spec.width <= 0
        || spec.height <= 0
        || spec.tile_width <= 0
        || spec.tile_height <= 0
        || spec.interval_ms <= 0
        || spec.thumbnail_count <= 0
    {
        return None;
    }
    let raw_idx = (position_ms.max(0) / spec.interval_ms) as i64;
    let frame_index = raw_idx.clamp(0, (spec.thumbnail_count - 1) as i64) as i32;
    let tiles_per_sheet = spec.tile_width * spec.tile_height;
    let sheet_index = frame_index / tiles_per_sheet;
    let index_in_sheet = frame_index % tiles_per_sheet;
    let col = index_in_sheet % spec.tile_width;
    let row = index_in_sheet / spec.tile_width;
    Some(TrickplayTileCrop {
        sheet_index,
        src_left: col * spec.width,
        src_top: row * spec.height,
        src_width: spec.width,
        src_height: spec.height,
        sheet_cols: spec.tile_width,
        sheet_rows: spec.tile_height,
    })
}

/// Exact port of Android `SeekPreviewPolicy.parseBifFrameRange` (little-endian BIF index).
pub fn parse_bif_frame_range(bif_index_bytes: &[u8], position_ms: i64) -> Option<BifFrameRange> {
    if bif_index_bytes.len() < 64 {
        return None;
    }
    let magic: [u8; 8] = [0x89, 0x42, 0x49, 0x46, 0x0D, 0x0A, 0x1A, 0x0A];
    if bif_index_bytes[..8] != magic {
        return None;
    }
    let le_i32 = |off: usize| -> i32 {
        i32::from_le_bytes([
            bif_index_bytes[off],
            bif_index_bytes[off + 1],
            bif_index_bytes[off + 2],
            bif_index_bytes[off + 3],
        ])
    };
    let le_u32 = |off: usize| -> u32 {
        u32::from_le_bytes([
            bif_index_bytes[off],
            bif_index_bytes[off + 1],
            bif_index_bytes[off + 2],
            bif_index_bytes[off + 3],
        ])
    };
    let image_count = le_i32(12);
    if image_count <= 0 {
        return None;
    }
    let raw_mult = le_i32(16);
    let ts_mult_ms = if raw_mult <= 0 { 1000i64 } else { raw_mult as i64 };
    let table_start = 64usize;
    let required = table_start.checked_add((image_count as usize + 1).checked_mul(8)?)?;
    if bif_index_bytes.len() < required {
        return None;
    }

    let target_ts = (position_ms.max(0) / ts_mult_ms) as i32;
    let mut chosen_idx = 0usize;
    for i in 0..(image_count as usize) {
        let ts = le_i32(table_start + i * 8);
        if ts <= target_ts {
            chosen_idx = i;
        } else {
            break;
        }
    }
    let offset = le_u32(table_start + chosen_idx * 8 + 4) as u64;
    let next_offset = le_u32(table_start + (chosen_idx + 1) * 8 + 4) as u64;
    if next_offset <= offset || offset == 0 {
        return None;
    }
    let length = (next_offset - offset) as usize;
    if length == 0 || length > MAX_FRAME_BYTES {
        return None;
    }
    Some(BifFrameRange {
        offset_bytes: offset,
        length_bytes: length,
    })
}

/// Consecutive failure tracker for a single playback stream (3 failures disables thumbnails).
#[derive(Debug, Default)]
pub struct FailureTracker {
    pub consecutive_failures: u32,
    pub disabled: bool,
}

impl FailureTracker {
    pub fn record_success(&mut self) {
        self.consecutive_failures = 0;
    }

    pub fn record_failure(&mut self) -> bool {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        if self.consecutive_failures >= MAX_CONSECUTIVE_FAILURES {
            self.disabled = true;
        }
        self.disabled
    }
}

/// Monotonic generation slot ensuring only the newest scrub request wins.
static ACTIVE_GEN: AtomicU64 = AtomicU64::new(0);
static ACTIVE_CHILD: OnceLock<Mutex<Option<(Child, PathBuf)>>> = OnceLock::new();
static TRACKER_STREAM_KEY: OnceLock<Mutex<(String, FailureTracker, bool)>> = OnceLock::new();

fn active_child_slot() -> &'static Mutex<Option<(Child, PathBuf)>> {
    ACTIVE_CHILD.get_or_init(|| Mutex::new(None))
}

fn tracker_slot() -> &'static Mutex<(String, FailureTracker, bool)> {
    TRACKER_STREAM_KEY.get_or_init(|| Mutex::new((String::new(), FailureTracker::default(), false)))
}

pub fn cancel_all() {
    ACTIVE_GEN.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = active_child_slot().lock() {
        if let Some((mut child, tmp_dir)) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_dir_all(&tmp_dir);
        }
    }
}

fn same_origin(base: &Url, target: &Url) -> bool {
    base.scheme().eq_ignore_ascii_case(target.scheme())
        && base.host_str().map(|h| h.to_ascii_lowercase())
            == target.host_str().map(|h| h.to_ascii_lowercase())
        && base.port_or_known_default() == target.port_or_known_default()
}

fn preview_http_client() -> Client {
    Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
        .expect("preview http client")
}

/// Parses Jellyfin/Emby `Items?Ids=...&Fields=Trickplay` JSON picking width closest to 320.
pub fn parse_trickplay_spec_json(root: &Value) -> Option<TrickplaySpec> {
    let first_item = root.get("Items")?.as_array()?.first()?;
    let trick_obj = first_item.get("Trickplay")?.as_object()?;
    let media_source_map = trick_obj.values().next()?.as_object()?;
    let chosen = media_source_map
        .values()
        .filter_map(|v| v.as_object())
        .min_by_key(|m| {
            let w = m.get("Width").and_then(|v| v.as_i64()).unwrap_or(320) as i32;
            (w - THUMB_WIDTH).abs()
        })?;
    Some(TrickplaySpec {
        width: chosen.get("Width")?.as_i64()? as i32,
        height: chosen.get("Height")?.as_i64()? as i32,
        tile_width: chosen.get("TileWidth")?.as_i64()? as i32,
        tile_height: chosen.get("TileHeight")?.as_i64()? as i32,
        interval_ms: chosen.get("Interval")?.as_i64()?,
        thumbnail_count: chosen.get("ThumbnailCount")?.as_i64()? as i32,
    })
}

async fn try_server_preview(
    config_dir: &PathBuf,
    server_id: &str,
    item_id: &str,
    position_ms: i64,
    gen: u64,
) -> Option<SeekPreviewFrameResult> {
    let servers = load_all_servers(config_dir);
    let srv: &MediaServerConfig = servers.iter().find(|s| s.id == server_id && s.enabled)?;
    let base_url = Url::parse(srv.base_url.trim()).ok()?;
    let origin = format!(
        "{}://{}{}",
        base_url.scheme(),
        base_url.host_str()?,
        base_url.port().map(|p| format!(":{p}")).unwrap_or_default()
    );
    let client = preview_http_client();

    match srv.server_type {
        MediaServerType::Jellyfin | MediaServerType::Emby => {
            if srv.token.trim().is_empty() {
                return None;
            }
            let meta_url = Url::parse(&format!("{origin}/Items?Ids={item_id}&Fields=Trickplay")).ok()?;
            if !same_origin(&base_url, &meta_url) {
                return None;
            }
            let resp = client
                .get(meta_url)
                .header("X-Emby-Token", srv.token.trim())
                .header("Accept", "application/json")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() || ACTIVE_GEN.load(Ordering::SeqCst) != gen {
                return None;
            }
            let root: Value = resp.json().await.ok()?;
            let spec = parse_trickplay_spec_json(&root)?;
            let crop = resolve_trickplay_tile(&spec, position_ms)?;
            let sheet_url = Url::parse(&format!(
                "{origin}/Videos/{item_id}/Trickplay/{}/{}.jpg",
                spec.width, crop.sheet_index
            ))
            .ok()?;
            if !same_origin(&base_url, &sheet_url) || ACTIVE_GEN.load(Ordering::SeqCst) != gen {
                return None;
            }
            let img_resp = client
                .get(sheet_url)
                .header("X-Emby-Token", srv.token.trim())
                .send()
                .await
                .ok()?;
            if !img_resp.status().is_success() {
                return None;
            }
            let bytes = img_resp.bytes().await.ok()?;
            if bytes.is_empty() || bytes.len() > MAX_SHEET_BYTES {
                return None;
            }
            let b64 = STANDARD.encode(&bytes);
            Some(SeekPreviewFrameResult {
                data_url: format!("data:image/jpeg;base64,{b64}"),
                crop: Some(crop),
            })
        }
        MediaServerType::Plex => {
            if srv.token.trim().is_empty() {
                return None;
            }
            // Resolve part ID from metadata (header auth only) if item_id is a ratingKey.
            let mut part_id = item_id.to_string();
            let meta_url = Url::parse(&format!("{origin}/library/metadata/{item_id}")).ok()?;
            if same_origin(&base_url, &meta_url) {
                if let Ok(mr) = client
                    .get(meta_url)
                    .header("X-Plex-Token", srv.token.trim())
                    .header("Accept", "application/json")
                    .send()
                    .await
                {
                    if mr.status().is_success() {
                        if let Ok(v) = mr.json::<Value>().await {
                            if let Some(pid) = v["MediaContainer"]["Metadata"][0]["Media"][0]["Part"][0]["id"]
                                .as_i64()
                                .map(|n| n.to_string())
                                .or_else(|| {
                                    v["MediaContainer"]["Metadata"][0]["Media"][0]["Part"][0]["id"]
                                        .as_str()
                                        .map(|s| s.to_string())
                                })
                            {
                                part_id = pid;
                            }
                        }
                    }
                }
            }
            let bif_url = Url::parse(&format!("{origin}/library/parts/{part_id}/indexes/sd")).ok()?;
            if !same_origin(&base_url, &bif_url) {
                return None;
            }
            let idx_resp = client
                .get(bif_url.clone())
                .header("X-Plex-Token", srv.token.trim())
                .header("Range", "bytes=0-65535")
                .send()
                .await
                .ok()?;
            if !(idx_resp.status().is_success() || idx_resp.status().as_u16() == 206)
                || ACTIVE_GEN.load(Ordering::SeqCst) != gen
            {
                return None;
            }
            let idx_bytes = idx_resp.bytes().await.ok()?;
            let range = parse_bif_frame_range(&idx_bytes, position_ms)?;
            let end_byte = range.offset_bytes + range.length_bytes as u64 - 1;
            let frame_resp = client
                .get(bif_url)
                .header("X-Plex-Token", srv.token.trim())
                .header("Range", format!("bytes={}-{end_byte}", range.offset_bytes))
                .send()
                .await
                .ok()?;
            if !(frame_resp.status().is_success() || frame_resp.status().as_u16() == 206) {
                return None;
            }
            let bytes = frame_resp.bytes().await.ok()?;
            if bytes.is_empty() || bytes.len() > MAX_FRAME_BYTES {
                return None;
            }
            let b64 = STANDARD.encode(&bytes);
            Some(SeekPreviewFrameResult {
                data_url: format!("data:image/jpeg;base64,{b64}"),
                crop: None,
            })
        }
        MediaServerType::WebDav => None,
    }
}

fn extract_frame_with_bundled_mpv(
    app: &AppHandle,
    url: &str,
    position_ms: i64,
    gen: u64,
    timeout_ms: u64,
) -> Option<SeekPreviewFrameResult> {
    let parsed = Url::parse(url.trim()).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let mpv_path = find_bundled_mpv(Some(app))?;
    let tmp_dir = std::env::temp_dir().join(format!(
        "quern_seek_{}_{}",
        std::process::id(),
        gen
    ));
    let _ = fs::remove_dir_all(&tmp_dir);
    fs::create_dir_all(&tmp_dir).ok()?;

    let start_sec = (position_ms.max(0) as f64) / 1000.0;
    let mut cmd = Command::new(&mpv_path);
    cmd.args([
        "--no-config",
        "--ao=null",
        "--mute=yes",
        "--no-audio",
        "--no-sub",
        "--vo=image",
        "--vo-image-format=jpeg",
        &format!("--vo-image-outdir={}", tmp_dir.to_string_lossy()),
        "--frames=1",
        &format!("--start={start_sec:.2}"),
        "--hr-seek=no",
        &format!("--vf=scale={THUMB_WIDTH}:{THUMB_HEIGHT}:force_original_aspect_ratio=decrease"),
        "--pause=no",
        "--",
        url.trim(),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return None;
        }
    };

    if let Ok(mut guard) = active_child_slot().lock() {
        if let Some((mut prev_child, prev_dir)) = guard.take() {
            let _ = prev_child.kill();
            let _ = prev_child.wait();
            let _ = fs::remove_dir_all(&prev_dir);
        }
        *guard = Some((child, tmp_dir.clone()));
    } else {
        let mut c = child;
        let _ = c.kill();
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut frame_bytes: Option<Vec<u8>> = None;
    loop {
        if ACTIVE_GEN.load(Ordering::SeqCst) != gen {
            break;
        }
        if Instant::now() >= deadline {
            break;
        }
        let exited = if let Ok(mut guard) = active_child_slot().lock() {
            if let Some((ref mut c, _)) = *guard {
                c.try_wait().ok().flatten().is_some()
            } else {
                true
            }
        } else {
            true
        };
        if exited {
            let candidate = tmp_dir.join("00000001.jpg");
            if let Ok(bytes) = fs::read(&candidate) {
                if !bytes.is_empty() && bytes.len() <= MAX_FRAME_BYTES {
                    frame_bytes = Some(bytes);
                }
            }
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }

    if let Ok(mut guard) = active_child_slot().lock() {
        if let Some((ref mut c, ref dir)) = *guard {
            if dir == &tmp_dir {
                let _ = c.kill();
                let _ = c.wait();
                let _ = guard.take();
            }
        }
    }
    let _ = fs::remove_dir_all(&tmp_dir);

    if ACTIVE_GEN.load(Ordering::SeqCst) != gen {
        return None;
    }
    frame_bytes.map(|bytes| SeekPreviewFrameResult {
        data_url: format!("data:image/jpeg;base64,{}", STANDARD.encode(&bytes)),
        crop: None,
    })
}

pub async fn fetch_preview_frame(
    app: AppHandle,
    config_dir: PathBuf,
    stream_key: String,
    stream_url: Option<String>,
    server_id: Option<String>,
    server_item_id: Option<String>,
    position_ms: i64,
    is_playing: bool,
    buffered_ahead_ms: i64,
    codec_hint: Option<String>,
) -> Option<SeekPreviewFrameResult> {
    if is_dolby_vision_profile5(codec_hint.as_deref()) {
        return None;
    }
    if !should_allow_network_read(is_playing, buffered_ahead_ms) {
        return None;
    }

    let first_completed = {
        let mut guard = tracker_slot().lock().ok()?;
        if guard.0 != stream_key {
            *guard = (stream_key.clone(), FailureTracker::default(), false);
        }
        if guard.1.disabled {
            return None;
        }
        guard.2
    };

    // Newest position wins: bump generation and kill any prior child process
    cancel_all();
    let gen = ACTIVE_GEN.load(Ordering::SeqCst);

    // D1: Jellyfin/Emby trickplay & Plex BIF first (header auth only)
    let result = if let (Some(sid), Some(iid)) = (server_id.as_deref(), server_item_id.as_deref()) {
        try_server_preview(&config_dir, sid, iid, position_ms, gen).await
    } else if let Some(url) = stream_url {
        // D2: Low-priority hidden bundled mpv instance for HTTP streams
        let timeout_ms = if first_completed {
            SUBSEQUENT_TIMEOUT_MS
        } else {
            FIRST_TIMEOUT_MS
        };
        tokio::task::spawn_blocking(move || {
            extract_frame_with_bundled_mpv(&app, &url, position_ms, gen, timeout_ms)
        })
        .await
        .ok()
        .flatten()
    } else {
        None
    };

    // Cancelled by a newer scrub position -> do NOT count as a failure!
    if ACTIVE_GEN.load(Ordering::SeqCst) != gen {
        return None;
    }

    if let Ok(mut guard) = tracker_slot().lock() {
        if guard.0 == stream_key {
            if result.is_some() {
                guard.1.record_success();
                guard.2 = true;
            } else {
                guard.1.record_failure();
            }
        }
    }
    result
}

#[cfg(test)]
mod seek_preview_tests {
    use super::*;

    #[test]
    fn trickplay_tile_crop_math_matches_android() {
        let spec = TrickplaySpec {
            width: 320,
            height: 180,
            tile_width: 10,
            tile_height: 10,
            interval_ms: 10_000,
            thumbnail_count: 250,
        };
        // Frame 0 -> sheet 0, (0, 0)
        let c0 = resolve_trickplay_tile(&spec, 0).unwrap();
        assert_eq!(c0.sheet_index, 0);
        assert_eq!((c0.src_left, c0.src_top), (0, 0));

        // Frame 105 (1050s) -> sheet 1, index 5 -> col 5, row 0
        let c1 = resolve_trickplay_tile(&spec, 1_050_000).unwrap();
        assert_eq!(c1.sheet_index, 1);
        assert_eq!((c1.src_left, c1.src_top), (5 * 320, 0));

        // Frame 214 (2140s) -> sheet 2, index 14 -> col 4, row 1
        let c2 = resolve_trickplay_tile(&spec, 2_140_000).unwrap();
        assert_eq!(c2.sheet_index, 2);
        assert_eq!((c2.src_left, c2.src_top), (4 * 320, 180));

        // Trickplay JSON parser chooses width closest to 320
        let root = serde_json::json!({
            "Items": [{
                "Trickplay": {
                    "src1": {
                        "160": { "Width": 160, "Height": 90, "TileWidth": 5, "TileHeight": 5, "Interval": 10000, "ThumbnailCount": 50 },
                        "320": { "Width": 320, "Height": 180, "TileWidth": 10, "TileHeight": 10, "Interval": 10000, "ThumbnailCount": 50 }
                    }
                }
            }]
        });
        assert_eq!(parse_trickplay_spec_json(&root).unwrap().width, 320);
    }

    #[test]
    fn plex_bif_index_parsing_matches_android() {
        let mut buf = vec![0u8; 64 + 3 * 8];
        buf[..8].copy_from_slice(&[0x89, 0x42, 0x49, 0x46, 0x0D, 0x0A, 0x1A, 0x0A]);
        // image count = 2 at offset 12
        buf[12..16].copy_from_slice(&2i32.to_le_bytes());
        // multiplier = 1000 ms at offset 16
        buf[16..20].copy_from_slice(&1000i32.to_le_bytes());
        // entry 0: ts=0, offset=100
        buf[64..68].copy_from_slice(&0i32.to_le_bytes());
        buf[68..72].copy_from_slice(&100u32.to_le_bytes());
        // entry 1: ts=10, offset=2500
        buf[72..76].copy_from_slice(&10i32.to_le_bytes());
        buf[76..80].copy_from_slice(&2500u32.to_le_bytes());
        // sentinel: ts=-1, offset=5500
        buf[80..84].copy_from_slice(&(-1i32).to_le_bytes());
        buf[84..88].copy_from_slice(&5500u32.to_le_bytes());

        let r0 = parse_bif_frame_range(&buf, 5_000).unwrap();
        assert_eq!(r0.offset_bytes, 100);
        assert_eq!(r0.length_bytes, 2400);

        let r1 = parse_bif_frame_range(&buf, 12_000).unwrap();
        assert_eq!(r1.offset_bytes, 2500);
        assert_eq!(r1.length_bytes, 3000);

        // Invalid magic rejected
        let mut bad = buf.clone();
        bad[0] = 0;
        assert!(parse_bif_frame_range(&bad, 0).is_none());
    }

    #[test]
    fn newest_position_wins_and_three_failures_disable_stream() {
        let mut tracker = FailureTracker::default();
        assert!(!tracker.record_failure());
        assert!(!tracker.record_failure());
        tracker.record_success();
        assert_eq!(tracker.consecutive_failures, 0);
        assert!(!tracker.record_failure());
        assert!(!tracker.record_failure());
        assert!(tracker.record_failure(), "3 consecutive failures disable stream");
        assert!(tracker.disabled);

        let g1 = ACTIVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let g2 = ACTIVE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(g2 > g1, "newer scrub request strictly advances generation");
    }

    #[test]
    fn gates_dv5_and_buffer_ahead_correctly() {
        assert!(is_dolby_vision_profile5(Some("dvhe.05.06")));
        assert!(is_dolby_vision_profile5(Some("dvh1.05.01")));
        assert!(!is_dolby_vision_profile5(Some("dvhe.08.06")));
        assert!(!is_dolby_vision_profile5(Some("hev1.1.6.L150")));

        assert!(should_allow_network_read(false, 0), "paused always allowed");
        assert!(!should_allow_network_read(true, 9_999), "playing with <10s blocked");
        assert!(should_allow_network_read(true, 10_000), "playing with >=10s allowed");
    }
}
