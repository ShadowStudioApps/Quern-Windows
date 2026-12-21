use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const STATE_FILE_NAME: &str = "window_state.json";
pub const MIN_WINDOW_WIDTH: u32 = 960;
pub const MIN_WINDOW_HEIGHT: u32 = 600;
const MAX_WINDOW_WIDTH: u32 = 7680;
const MAX_WINDOW_HEIGHT: u32 = 4320;
const MIN_VISIBLE_PX_X: i32 = 120;
const MIN_VISIBLE_PX_Y: i32 = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
    #[serde(default)]
    pub fullscreen: bool,
}

impl Default for SavedWindowState {
    fn default() -> Self {
        Self {
            x: 0,
            y: 0,
            width: 1280,
            height: 800,
            maximized: false,
            fullscreen: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SanitizedWindowPlacement {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
    pub fullscreen: bool,
    pub center: bool,
}

static LAST_NORMAL: OnceLock<Mutex<Option<SavedWindowState>>> = OnceLock::new();

fn last_normal_slot() -> &'static Mutex<Option<SavedWindowState>> {
    LAST_NORMAL.get_or_init(|| Mutex::new(None))
}

fn state_path(dir: &Path) -> PathBuf {
    dir.join(STATE_FILE_NAME)
}

pub fn load_saved_state(dir: &Path) -> Option<SavedWindowState> {
    let raw = fs::read_to_string(state_path(dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_state_to_disk(dir: &Path, state: &SavedWindowState) {
    let _ = fs::create_dir_all(dir);
    let path = state_path(dir);
    let tmp = dir.join(format!("{STATE_FILE_NAME}.tmp"));
    if let Ok(raw) = serde_json::to_string_pretty(state) {
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

fn has_visible_overlap(win_x: i32, win_y: i32, win_w: u32, win_h: u32, mon: MonitorRect) -> bool {
    let wx1 = win_x as i64;
    let wy1 = win_y as i64;
    let wx2 = wx1 + win_w as i64;
    let wy2 = wy1 + win_h as i64;

    let mx1 = mon.x as i64;
    let my1 = mon.y as i64;
    let mx2 = mx1 + mon.width as i64;
    let my2 = my1 + mon.height as i64;

    let overlap_x = wx2.min(mx2) - wx1.max(mx1);
    let overlap_y = wy2.min(my2) - wy1.max(my1);

    let req_x = (MIN_VISIBLE_PX_X as i64).min(win_w as i64).min(mon.width as i64);
    let req_y = (MIN_VISIBLE_PX_Y as i64).min(win_h as i64).min(mon.height as i64);

    overlap_x >= req_x && overlap_y >= req_y
}

/// Validates saved window geometry against currently connected monitors.
/// Clamps size to `[min_w..=7680] x [min_h..=4320]`, and sets `center = true`
/// when the saved position is off-screen or no monitors are reported.
pub fn sanitize_window_state(
    saved: &SavedWindowState,
    monitors: &[MonitorRect],
    min_w: u32,
    min_h: u32,
) -> SanitizedWindowPlacement {
    let mut width = saved.width.clamp(min_w, MAX_WINDOW_WIDTH);
    let mut height = saved.height.clamp(min_h, MAX_WINDOW_HEIGHT);

    if monitors.is_empty() {
        return SanitizedWindowPlacement {
            x: 0,
            y: 0,
            width,
            height,
            maximized: saved.maximized,
            fullscreen: saved.fullscreen,
            center: true,
        };
    }

    let visible_mon = monitors
        .iter()
        .copied()
        .find(|m| has_visible_overlap(saved.x, saved.y, width, height, *m));

    match visible_mon {
        Some(m) => {
            if m.width >= min_w {
                width = width.min(m.width);
            }
            if m.height >= min_h {
                height = height.min(m.height);
            }
            SanitizedWindowPlacement {
                x: saved.x,
                y: saved.y,
                width,
                height,
                maximized: saved.maximized,
                fullscreen: saved.fullscreen,
                center: false,
            }
        }
        None => {
            let primary = monitors[0];
            if primary.width >= min_w {
                width = width.min(primary.width);
            }
            if primary.height >= min_h {
                height = height.min(primary.height);
            }
            SanitizedWindowPlacement {
                x: 0,
                y: 0,
                width,
                height,
                maximized: saved.maximized,
                fullscreen: saved.fullscreen,
                center: true,
            }
        }
    }
}

/// Computes the next persisted state while keeping the last known normal
/// (unmaximized, non-fullscreen) bounds intact.
#[allow(clippy::too_many_arguments)]
pub fn merge_window_snapshot(
    prev_normal: Option<SavedWindowState>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
    fullscreen: bool,
    minimized: bool,
    hidden: bool,
) -> Option<SavedWindowState> {
    if minimized || hidden {
        return prev_normal;
    }
    if maximized || fullscreen {
        let mut base = prev_normal.unwrap_or_default();
        base.maximized = maximized;
        base.fullscreen = fullscreen;
        return Some(base);
    }
    if width < 200 || height < 200 {
        return prev_normal;
    }
    Some(SavedWindowState {
        x,
        y,
        width,
        height,
        maximized: false,
        fullscreen: false,
    })
}

pub fn restore_window_state(window: &WebviewWindow, dir: &Path) {
    let Some(saved) = load_saved_state(dir) else {
        return;
    };
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            MonitorRect {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect();

    let placement = sanitize_window_state(&saved, &monitors, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT);
    let _ = window.set_size(PhysicalSize::new(placement.width, placement.height));
    if placement.center {
        let _ = window.center();
    } else {
        let _ = window.set_position(PhysicalPosition::new(placement.x, placement.y));
    }

    {
        let mut guard = last_normal_slot().lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(SavedWindowState {
            x: if placement.center { saved.x } else { placement.x },
            y: if placement.center { saved.y } else { placement.y },
            width: placement.width,
            height: placement.height,
            maximized: placement.maximized,
            fullscreen: placement.fullscreen,
        });
    }

    if placement.fullscreen {
        let _ = window.set_fullscreen(true);
    } else if placement.maximized {
        let _ = window.maximize();
    }
}

pub fn capture_and_save(window: &WebviewWindow, dir: &Path, flush_to_disk: bool) {
    let visible = window.is_visible().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let pos = window.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let size = window.inner_size().unwrap_or(PhysicalSize::new(1280, 800));

    let next_opt = {
        let mut guard = last_normal_slot().lock().unwrap_or_else(|e| e.into_inner());
        let prev = guard.clone().or_else(|| load_saved_state(dir));
        let merged = merge_window_snapshot(
            prev,
            pos.x,
            pos.y,
            size.width,
            size.height,
            maximized,
            fullscreen,
            minimized,
            !visible,
        );
        if let Some(ref m) = merged {
            *guard = Some(m.clone());
        }
        merged
    };

    if flush_to_disk {
        if let Some(state) = next_opt {
            save_state_to_disk(dir, &state);
        }
    }
}

pub fn flush_last_saved_state(dir: &Path) {
    let state = {
        let guard = last_normal_slot().lock().unwrap_or_else(|e| e.into_inner());
        guard.clone()
    };
    if let Some(s) = state {
        save_state_to_disk(dir, &s);
    }
}

#[cfg(test)]
mod window_state_tests {
    use super::*;

    fn mon_1080p(x: i32, y: i32) -> MonitorRect {
        MonitorRect {
            x,
            y,
            width: 1920,
            height: 1080,
        }
    }

    #[test]
    fn restores_valid_position_on_primary_and_secondary_monitors() {
        let monitors = vec![mon_1080p(0, 0), mon_1080p(1920, 0)];
        let primary = SavedWindowState {
            x: 100,
            y: 80,
            width: 1280,
            height: 800,
            maximized: false,
            fullscreen: false,
        };
        let p1 = sanitize_window_state(&primary, &monitors, 960, 600);
        assert!(!p1.center);
        assert_eq!((p1.x, p1.y, p1.width, p1.height), (100, 80, 1280, 800));

        let secondary = SavedWindowState {
            x: 2100,
            y: 120,
            width: 1400,
            height: 900,
            maximized: true,
            fullscreen: false,
        };
        let p2 = sanitize_window_state(&secondary, &monitors, 960, 600);
        assert!(!p2.center);
        assert!(p2.maximized);
        assert_eq!((p2.x, p2.y, p2.width, p2.height), (2100, 120, 1400, 900));
    }

    #[test]
    fn off_screen_or_barely_visible_falls_back_to_centered() {
        let monitors = vec![mon_1080p(0, 0)];
        let unplugged = SavedWindowState {
            x: 2600,
            y: 200,
            width: 1280,
            height: 800,
            maximized: false,
            fullscreen: false,
        };
        assert!(sanitize_window_state(&unplugged, &monitors, 960, 600).center);

        // Only 30 px visible horizontally (< 120 px threshold)
        let edge = SavedWindowState {
            x: 1890,
            y: 100,
            width: 1280,
            height: 800,
            maximized: false,
            fullscreen: false,
        };
        assert!(sanitize_window_state(&edge, &monitors, 960, 600).center);

        // Empty monitor list also centers safely
        assert!(sanitize_window_state(&edge, &[], 960, 600).center);
    }

    #[test]
    fn clamps_invalid_and_oversized_dimensions() {
        let monitors = vec![mon_1080p(0, 0)];
        let tiny = SavedWindowState {
            x: 50,
            y: 50,
            width: 0,
            height: 100,
            maximized: false,
            fullscreen: false,
        };
        let pt = sanitize_window_state(&tiny, &monitors, 960, 600);
        assert_eq!((pt.width, pt.height), (960, 600));

        let huge = SavedWindowState {
            x: 0,
            y: 0,
            width: 99999,
            height: 99999,
            maximized: false,
            fullscreen: false,
        };
        let ph = sanitize_window_state(&huge, &monitors, 960, 600);
        assert_eq!((ph.width, ph.height), (1920, 1080));
    }

    #[test]
    fn preserves_normal_bounds_while_maximized_fullscreen_or_minimized() {
        let normal = SavedWindowState {
            x: 120,
            y: 90,
            width: 1280,
            height: 760,
            maximized: false,
            fullscreen: false,
        };
        let maxed = merge_window_snapshot(Some(normal.clone()), -8, -8, 1920, 1040, true, false, false, false)
            .expect("merged");
        assert_eq!((maxed.x, maxed.y, maxed.width, maxed.height), (120, 90, 1280, 760));
        assert!(maxed.maximized && !maxed.fullscreen);

        let fs = merge_window_snapshot(Some(normal.clone()), 0, 0, 1920, 1080, false, true, false, false)
            .expect("merged");
        assert_eq!((fs.x, fs.y, fs.width, fs.height), (120, 90, 1280, 760));
        assert!(fs.fullscreen);

        let mini = merge_window_snapshot(Some(normal.clone()), -32000, -32000, 160, 28, false, false, true, false);
        assert_eq!(mini, Some(normal.clone()));

        let hidden = merge_window_snapshot(Some(normal.clone()), 0, 0, 100, 100, false, false, false, true);
        assert_eq!(hidden, Some(normal));
    }
}
