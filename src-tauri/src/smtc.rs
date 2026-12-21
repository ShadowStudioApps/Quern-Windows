use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[cfg(windows)]
use std::sync::{mpsc, Mutex, OnceLock};
#[cfg(windows)]
use tauri::{Emitter, Manager};

pub const SMTC_COMMAND_EVENT: &str = "smtc://command";
const MAX_DISPLAY_TEXT_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcMetadata {
    pub title: String,
    #[serde(default)]
    pub episode_label: Option<String>,
    #[serde(default)]
    pub has_next: bool,
    #[serde(default)]
    pub media_type: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmtcPlaybackState {
    Playing,
    Paused,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SmtcButtonFlags {
    pub play: bool,
    pub pause: bool,
    pub stop: bool,
    pub next: bool,
    pub previous: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmtcCommandAction {
    Play,
    Pause,
    Stop,
    Next,
    Previous,
}

/// Strips control characters and rejects URLs/paths so stream URLs, tokens,
/// or local file paths can never appear in Windows Now Playing metadata.
pub fn sanitize_display_text(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("://")
        || lower.starts_with("magnet:")
        || lower.starts_with("\\\\")
        || (trimmed.len() >= 3
            && trimmed.as_bytes()[0].is_ascii_alphabetic()
            && trimmed.as_bytes()[1] == b':'
            && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/'))
        || trimmed.starts_with('/')
    {
        return String::new();
    }
    trimmed.chars().take(MAX_DISPLAY_TEXT_CHARS).collect()
}

pub fn build_display_fields(meta: &SmtcMetadata) -> (String, String) {
    let title = sanitize_display_text(&meta.title);
    let safe_title = if title.is_empty() {
        "Quern".to_string()
    } else {
        title
    };
    let subtitle = meta
        .episode_label
        .as_deref()
        .map(sanitize_display_text)
        .unwrap_or_default();
    (safe_title, subtitle)
}

pub fn map_playback_state(active: bool, paused: bool) -> SmtcPlaybackState {
    if !active {
        SmtcPlaybackState::Stopped
    } else if paused {
        SmtcPlaybackState::Paused
    } else {
        SmtcPlaybackState::Playing
    }
}

pub fn compute_button_flags(active: bool, has_next: bool) -> SmtcButtonFlags {
    if !active {
        return SmtcButtonFlags {
            play: false,
            pause: false,
            stop: false,
            next: false,
            previous: false,
        };
    }
    SmtcButtonFlags {
        play: true,
        pause: true,
        stop: true,
        next: has_next,
        previous: true,
    }
}

/// Maps WinRT `SystemMediaTransportControlsButton` enum integers.
pub fn map_button_code(code: i32) -> Option<SmtcCommandAction> {
    match code {
        0 => Some(SmtcCommandAction::Play),
        1 => Some(SmtcCommandAction::Pause),
        2 => Some(SmtcCommandAction::Stop),
        6 => Some(SmtcCommandAction::Next),
        7 => Some(SmtcCommandAction::Previous),
        _ => None,
    }
}

/// Converts seconds to WinRT `TimeSpan` (100-nanosecond ticks), clamping safely.
pub fn seconds_to_timespan_100ns(seconds: f64) -> i64 {
    if !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    let capped = seconds.min(86_400.0 * 30.0);
    (capped * 10_000_000.0).round() as i64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcUpdatePayload {
    pub active: bool,
    pub title: String,
    #[serde(default)]
    pub episode_label: Option<String>,
    #[serde(default)]
    pub media_type: String,
    #[serde(default)]
    pub has_next: bool,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub position_sec: f64,
    #[serde(default)]
    pub duration_sec: f64,
}

#[cfg(windows)]
enum SmtcMsg {
    Update {
        hwnd: isize,
        payload: SmtcUpdatePayload,
    },
    Clear,
}

#[cfg(windows)]
struct SmtcHandle {
    tx: mpsc::Sender<SmtcMsg>,
}

#[cfg(windows)]
static SMTC: OnceLock<Mutex<Option<SmtcHandle>>> = OnceLock::new();

#[cfg(windows)]
fn smtc_slot() -> &'static Mutex<Option<SmtcHandle>> {
    SMTC.get_or_init(|| Mutex::new(None))
}

#[cfg(windows)]
fn ensure_worker(app: AppHandle) -> Option<mpsc::Sender<SmtcMsg>> {
    let mut guard = smtc_slot().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(h) = guard.as_ref() {
        return Some(h.tx.clone());
    }
    let (tx, rx) = mpsc::channel::<SmtcMsg>();
    let spawn_res = std::thread::Builder::new()
        .name("quern-smtc".to_string())
        .spawn(move || {
            run_smtc_worker(app, rx);
        });
    if spawn_res.is_ok() {
        *guard = Some(SmtcHandle { tx: tx.clone() });
        Some(tx)
    } else {
        None
    }
}

#[cfg(windows)]
fn run_smtc_worker(app: AppHandle, rx: mpsc::Receiver<SmtcMsg>) {
    use windows::core::HSTRING;
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls,
        SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::{
        ISystemMediaTransportControlsInterop, RoInitialize, RO_INIT_MULTITHREADED,
    };

    let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };

    let mut active_hwnd: isize = 0;
    let mut controls: Option<SystemMediaTransportControls> = None;
    let mut event_token: Option<i64> = None;
    let mut last_title = String::new();
    let mut last_subtitle = String::new();

    while let Ok(msg) = rx.recv() {
        match msg {
            SmtcMsg::Update { hwnd, payload } => {
                if hwnd == 0 {
                    continue;
                }
                if controls.is_none() || active_hwnd != hwnd {
                    if let (Some(c), Some(tok)) = (controls.take(), event_token.take()) {
                        let _ = c.RemoveButtonPressed(tok);
                        let _ = c.SetIsEnabled(false);
                    }
                    let created: windows::core::Result<SystemMediaTransportControls> = unsafe {
                        windows::core::factory::<
                            SystemMediaTransportControls,
                            ISystemMediaTransportControlsInterop,
                        >()
                        .and_then(|interop| interop.GetForWindow(HWND(hwnd as *mut _)))
                    };
                    if let Ok(c) = created {
                        let app_emit = app.clone();
                        let handler = TypedEventHandler::<
                            SystemMediaTransportControls,
                            SystemMediaTransportControlsButtonPressedEventArgs,
                        >::new(move |_sender, args| {
                            if let Some(a) = args.as_ref() {
                                if let Ok(btn) = a.Button() {
                                    if let Some(action) = map_button_code(btn.0) {
                                        let _ = app_emit.emit(SMTC_COMMAND_EVENT, action);
                                    }
                                }
                            }
                            Ok(())
                        });
                        if let Ok(tok) = c.ButtonPressed(&handler) {
                            event_token = Some(tok);
                            active_hwnd = hwnd;
                            controls = Some(c);
                            last_title.clear();
                            last_subtitle.clear();
                        }
                    }
                }

                let Some(c) = controls.as_ref() else {
                    continue;
                };

                let buttons = compute_button_flags(payload.active, payload.has_next);
                let _ = c.SetIsEnabled(payload.active);
                let _ = c.SetIsPlayEnabled(buttons.play);
                let _ = c.SetIsPauseEnabled(buttons.pause);
                let _ = c.SetIsStopEnabled(buttons.stop);
                let _ = c.SetIsNextEnabled(buttons.next);
                let _ = c.SetIsPreviousEnabled(buttons.previous);

                let status = match map_playback_state(payload.active, payload.paused) {
                    SmtcPlaybackState::Playing => MediaPlaybackStatus::Playing,
                    SmtcPlaybackState::Paused => MediaPlaybackStatus::Paused,
                    SmtcPlaybackState::Stopped => MediaPlaybackStatus::Stopped,
                };
                let _ = c.SetPlaybackStatus(status);

                let meta = SmtcMetadata {
                    title: payload.title,
                    episode_label: payload.episode_label,
                    has_next: payload.has_next,
                    media_type: payload.media_type,
                };
                let (title, subtitle) = build_display_fields(&meta);
                if title != last_title || subtitle != last_subtitle {
                    if let Ok(updater) = c.DisplayUpdater() {
                        let _ = updater.SetType(MediaPlaybackType::Video);
                        if let Ok(vp) = updater.VideoProperties() {
                            let _ = vp.SetTitle(&HSTRING::from(title.as_str()));
                            let _ = vp.SetSubtitle(&HSTRING::from(subtitle.as_str()));
                        }
                        let _ = updater.Update();
                        last_title = title;
                        last_subtitle = subtitle;
                    }
                }

                if payload.duration_sec > 0.0 && payload.duration_sec.is_finite() {
                    if let Ok(timeline) = SystemMediaTransportControlsTimelineProperties::new() {
                        let end_ticks = seconds_to_timespan_100ns(payload.duration_sec);
                        let pos_ticks =
                            seconds_to_timespan_100ns(payload.position_sec).clamp(0, end_ticks);
                        let _ = timeline.SetStartTime(TimeSpan { Duration: 0 });
                        let _ = timeline.SetMinSeekTime(TimeSpan { Duration: 0 });
                        let _ = timeline.SetEndTime(TimeSpan { Duration: end_ticks });
                        let _ = timeline.SetMaxSeekTime(TimeSpan { Duration: end_ticks });
                        let _ = timeline.SetPosition(TimeSpan { Duration: pos_ticks });
                        let _ = c.UpdateTimelineProperties(&timeline);
                    }
                }
            }
            SmtcMsg::Clear => {
                if let Some(c) = controls.as_ref() {
                    let _ = c.SetPlaybackStatus(MediaPlaybackStatus::Closed);
                    let _ = c.SetIsPlayEnabled(false);
                    let _ = c.SetIsPauseEnabled(false);
                    let _ = c.SetIsStopEnabled(false);
                    let _ = c.SetIsNextEnabled(false);
                    let _ = c.SetIsPreviousEnabled(false);
                    if let Ok(updater) = c.DisplayUpdater() {
                        let _ = updater.ClearAll();
                        let _ = updater.Update();
                    }
                    let _ = c.SetIsEnabled(false);
                    last_title.clear();
                    last_subtitle.clear();
                }
            }
        }
    }

    if let (Some(c), Some(tok)) = (controls.take(), event_token.take()) {
        let _ = c.RemoveButtonPressed(tok);
        let _ = c.SetIsEnabled(false);
    }
}

pub fn update_smtc(app: &AppHandle, payload: SmtcUpdatePayload) {
    #[cfg(windows)]
    {
        if !payload.active {
            clear_smtc();
            return;
        }
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        if let Some(tx) = ensure_worker(app.clone()) {
            let _ = tx.send(SmtcMsg::Update {
                hwnd: hwnd.0 as isize,
                payload,
            });
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app, payload);
    }
}

pub fn clear_smtc() {
    #[cfg(windows)]
    {
        let guard = smtc_slot().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(h) = guard.as_ref() {
            let _ = h.tx.send(SmtcMsg::Clear);
        }
    }
}

#[cfg(test)]
mod smtc_tests {
    use super::*;

    #[test]
    fn playback_state_mapping_covers_all_cases() {
        assert_eq!(map_playback_state(false, false), SmtcPlaybackState::Stopped);
        assert_eq!(map_playback_state(false, true), SmtcPlaybackState::Stopped);
        assert_eq!(map_playback_state(true, false), SmtcPlaybackState::Playing);
        assert_eq!(map_playback_state(true, true), SmtcPlaybackState::Paused);
    }

    #[test]
    fn button_flags_disable_next_without_next_episode_and_all_when_inactive() {
        let inactive = compute_button_flags(false, true);
        assert!(!inactive.play);
        assert!(!inactive.pause);
        assert!(!inactive.stop);
        assert!(!inactive.next);
        assert!(!inactive.previous);

        let movie = compute_button_flags(true, false);
        assert!(movie.play && movie.pause && movie.stop && movie.previous);
        assert!(!movie.next);

        let series_with_next = compute_button_flags(true, true);
        assert!(series_with_next.play && series_with_next.pause && series_with_next.stop);
        assert!(series_with_next.previous && series_with_next.next);
    }

    #[test]
    fn button_code_mapping_handles_supported_and_unknown_codes() {
        assert_eq!(map_button_code(0), Some(SmtcCommandAction::Play));
        assert_eq!(map_button_code(1), Some(SmtcCommandAction::Pause));
        assert_eq!(map_button_code(2), Some(SmtcCommandAction::Stop));
        assert_eq!(map_button_code(6), Some(SmtcCommandAction::Next));
        assert_eq!(map_button_code(7), Some(SmtcCommandAction::Previous));
        assert_eq!(map_button_code(99), None);
    }

    #[test]
    fn display_text_sanitizes_urls_paths_and_control_chars() {
        assert_eq!(sanitize_display_text("https://example.com/stream?token=abc"), "");
        assert_eq!(sanitize_display_text("http://192.168.1.10:8096/item"), "");
        assert_eq!(sanitize_display_text("file:///C:/videos/movie.mkv"), "");
        assert_eq!(sanitize_display_text("magnet:?xt=urn:btih:0000"), "");
        assert_eq!(sanitize_display_text(r"C:\Users\demo\movie.mkv"), "");
        assert_eq!(sanitize_display_text(r"\\nas\media\movie.mkv"), "");
        assert_eq!(sanitize_display_text("Demo\nShow\tTitle"), "Demo Show Title");

        let (title, sub) = build_display_fields(&SmtcMetadata {
            title: "Demo Show".to_string(),
            episode_label: Some("S1E2 · Pilot".to_string()),
            has_next: true,
            media_type: "series".to_string(),
        });
        assert_eq!(title, "Demo Show");
        assert_eq!(sub, "S1E2 · Pilot");

        let (fallback_title, empty_sub) = build_display_fields(&SmtcMetadata {
            title: "https://example.com/secret".to_string(),
            episode_label: Some(r"C:\secret\ep.mkv".to_string()),
            has_next: false,
            media_type: "movie".to_string(),
        });
        assert_eq!(fallback_title, "Quern");
        assert_eq!(empty_sub, "");
    }

    #[test]
    fn timespan_conversion_clamps_invalid_values() {
        assert_eq!(seconds_to_timespan_100ns(-5.0), 0);
        assert_eq!(seconds_to_timespan_100ns(f64::NAN), 0);
        assert_eq!(seconds_to_timespan_100ns(f64::INFINITY), 0);
        assert_eq!(seconds_to_timespan_100ns(1.5), 15_000_000);
        assert_eq!(seconds_to_timespan_100ns(120.0), 1_200_000_000);
    }
}
