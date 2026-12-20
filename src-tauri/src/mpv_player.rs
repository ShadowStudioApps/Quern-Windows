use serde::Serialize;
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, Once, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Gdi::CreateSolidBrush;
#[cfg(windows)]
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, GetWindow,
    GetWindowRect, IsIconic, PostMessageW, PostQuitMessage, RegisterClassW, SetWindowPos,
    ShowWindow, TranslateMessage, CS_HREDRAW, CS_VREDRAW, GW_HWNDNEXT, MA_NOACTIVATE, MSG,
    SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WM_CLOSE, WM_DESTROY, WM_MOUSEACTIVATE, WNDCLASSW,
    WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvTrackItem {
    pub id: i64,
    pub track_type: String,
    pub title: String,
    pub lang: String,
    pub codec: String,
    pub selected: bool,
    pub external: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvChapterItem {
    pub start_ms: i64,
    pub end_ms: Option<i64>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvStateSnapshot {
    pub active: bool,
    pub current_time: f64,
    pub duration: f64,
    pub buffered_end: f64,
    pub paused: bool,
    pub buffering: bool,
    pub eof_reached: bool,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub video_width: i64,
    pub video_height: i64,
    pub audio_tracks: Vec<MpvTrackItem>,
    pub sub_tracks: Vec<MpvTrackItem>,
    pub chapters: Vec<MpvChapterItem>,
    pub error: Option<String>,
}

struct ActiveMpvSession {
    child: Child,
    pipe_path: String,
    video_hwnd: isize,
    main_hwnd: isize,
}

static SESSION: OnceLock<Mutex<Option<ActiveMpvSession>>> = OnceLock::new();
static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);
static SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

fn session_lock() -> &'static Mutex<Option<ActiveMpvSession>> {
    SESSION.get_or_init(|| Mutex::new(None))
}

pub fn find_bundled_mpv(app: Option<&AppHandle>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            candidates.push(res_dir.join("resources").join("mpv").join("mpv.exe"));
            candidates.push(res_dir.join("mpv").join("mpv.exe"));
            candidates.push(res_dir.join("mpv.exe"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("mpv").join("mpv.exe"));
            candidates.push(dir.join("mpv").join("mpv.exe"));
            candidates.push(dir.join("mpv.exe"));
            // Also check dev target/release -> ../../resources/mpv/mpv.exe
            if let Some(p2) = dir.parent().and_then(|p| p.parent()) {
                candidates.push(p2.join("resources").join("mpv").join("mpv.exe"));
            }
        }
    }
    candidates.push(PathBuf::from(r"C:\Program Files\mpv\mpv.exe"));
    candidates.push(PathBuf::from(r"C:\mpv\mpv.exe"));

    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    None
}

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
unsafe extern "system" fn host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        WM_CLOSE => {
            DestroyWindow(hwnd);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

#[cfg(windows)]
static CLASS_REG: Once = Once::new();

#[cfg(windows)]
fn spawn_video_host_window(main_hwnd: isize) -> Result<isize, String> {
    let (tx, rx) = mpsc::channel::<Result<isize, String>>();
    std::thread::spawn(move || unsafe {
        let class_name = to_wide("QuernMpvVideoHost");
        let hinstance = GetModuleHandleW(std::ptr::null());
        CLASS_REG.call_once(|| {
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(host_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: CreateSolidBrush(0x000000),
                lpszMenuName: std::ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);
        });

        let mut rect = RECT {
            left: 100,
            top: 100,
            right: 1380,
            bottom: 900,
        };
        let _ = GetWindowRect(main_hwnd as HWND, &mut rect);
        let width = (rect.right - rect.left).max(320);
        let height = (rect.bottom - rect.top).max(200);

        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name.as_ptr(),
            to_wide("Quern Video Surface").as_ptr(),
            WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            rect.left,
            rect.top,
            width,
            height,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinstance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            let _ = tx.send(Err("Failed to create Win32 video host window".to_string()));
            return;
        }

        // Stack immediately underneath main_hwnd without stealing focus
        SetWindowPos(
            hwnd,
            main_hwnd as HWND,
            rect.left,
            rect.top,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );

        let _ = tx.send(Ok(hwnd as isize));

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });

    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "Timed out creating video host window".to_string())?
}

#[cfg(not(windows))]
fn spawn_video_host_window(_main_hwnd: isize) -> Result<isize, String> {
    Err("Embedded Win32 mpv host is Windows-only".to_string())
}

#[cfg(windows)]
fn sync_hwnd_pair(video_hwnd: isize, main_hwnd: isize) {
    if video_hwnd == 0 || main_hwnd == 0 {
        return;
    }
    unsafe {
        if IsIconic(main_hwnd as HWND) != 0 {
            ShowWindow(video_hwnd as HWND, SW_HIDE);
            return;
        }
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(main_hwnd as HWND, &mut rect) != 0 {
            let w = (rect.right - rect.left).max(1);
            let h = (rect.bottom - rect.top).max(1);
            SetWindowPos(
                video_hwnd as HWND,
                main_hwnd as HWND,
                rect.left,
                rect.top,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

#[cfg(windows)]
pub fn sync_window_bounds(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        let main_h = hwnd.0 as isize;
        if let Ok(guard) = session_lock().lock() {
            if let Some(sess) = guard.as_ref() {
                sync_hwnd_pair(sess.video_hwnd, main_h);
            }
        }
    }
}

#[cfg(not(windows))]
pub fn sync_window_bounds(_window: &WebviewWindow) {}

pub fn stop_mpv() {
    let prev = session_lock().lock().ok().and_then(|mut g| g.take());
    if let Some(mut sess) = prev {
        // Ask mpv to quit gracefully first
        let _ = send_ipc_commands(&sess.pipe_path, &[json!(["quit"])]);
        std::thread::sleep(Duration::from_millis(60));
        let _ = sess.child.kill();
        let _ = sess.child.wait();
        #[cfg(windows)]
        if sess.video_hwnd != 0 {
            unsafe {
                PostMessageW(sess.video_hwnd as HWND, WM_CLOSE, 0, 0);
            }
        }
    }
}

pub fn start_mpv(
    app: &AppHandle,
    window: &WebviewWindow,
    url: String,
    start_sec: f64,
    speed: f64,
    volume: f64,
    extra_headers: Option<&[String]>,
) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("Only http/https media URLs are supported".to_string());
    }

    stop_mpv();

    let mpv_bin = find_bundled_mpv(Some(app))
        .ok_or_else(|| "Embedded mpv engine not found in Quern resources".to_string())?;

    #[cfg(windows)]
    let main_hwnd = window
        .hwnd()
        .map_err(|e| format!("Failed to read window handle: {e}"))?
        .0 as isize;
    #[cfg(not(windows))]
    let main_hwnd: isize = 0;

    let video_hwnd = spawn_video_host_window(main_hwnd)?;
    let seq = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let pipe_path = format!(r"\\.\pipe\quern-mpv-{pid}-{seq}");

    let mut cmd = Command::new(&mpv_bin);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    cmd.arg(format!("--wid={video_hwnd}"))
        .arg("--no-border")
        .arg("--no-osc")
        .arg("--no-osd-bar")
        .arg("--osd-level=0")
        .arg("--no-input-default-bindings")
        .arg("--input-vo-keyboard=no")
        .arg("--keep-open=yes")
        .arg("--vo=gpu-next")
        .arg("--gpu-api=d3d11")
        .arg("--hwdec=auto-safe")
        .arg("--tone-mapping=bt.2446a")
        .arg("--sub-auto=no")
        .arg("--sid=no")
        .arg("--cache=yes")
        .arg("--demuxer-max-bytes=150MiB")
        .arg("--demuxer-max-back-bytes=50MiB")
        .arg(format!("--volume={}", volume.clamp(0.0, 100.0).round() as i32))
        .arg(format!("--speed={:.2}", speed.clamp(0.25, 4.0)))
        .arg(format!("--input-ipc-server={pipe_path}"))
        .arg(format!("--user-agent=QuernWindows/{}", env!("CARGO_PKG_VERSION")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if start_sec > 3.0 {
        cmd.arg(format!("--start=+{:.1}", start_sec));
    }
    if let Some(headers) = extra_headers {
        for h in headers {
            if !h.is_empty() && !h.contains('\r') && !h.contains('\n') {
                cmd.arg(format!("--http-header-fields-append={h}"));
            }
        }
    }
    cmd.arg("--").arg(&trimmed);

    let child = cmd.spawn().map_err(|e| format!("Failed to launch mpv: {e}"))?;

    // Wait briefly for mpv to create its named pipe (up to 2.5s)
    let deadline = Instant::now() + Duration::from_millis(2500);
    while Instant::now() < deadline {
        if OpenOptions::new().read(true).write(true).open(&pipe_path).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(45));
    }

    if let Ok(mut guard) = session_lock().lock() {
        *guard = Some(ActiveMpvSession {
            child,
            pipe_path,
            video_hwnd,
            main_hwnd,
        });
    }

    #[cfg(windows)]
    sync_hwnd_pair(video_hwnd, main_hwnd);

    Ok(())
}

fn send_ipc_commands(pipe_path: &str, commands: &[Value]) -> Result<Vec<Value>, String> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe_path)
        .map_err(|e| format!("mpv IPC unavailable: {e}"))?;

    let mut writer = file
        .try_clone()
        .map_err(|e| format!("mpv IPC clone failed: {e}"))?;
    let mut reader = BufReader::new(file);

    let mut results = Vec::with_capacity(commands.len());
    for cmd in commands {
        let req_id = NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed);
        let payload = json!({
            "command": cmd,
            "request_id": req_id
        });
        let line = format!("{payload}\n");
        writer
            .write_all(line.as_bytes())
            .map_err(|e| format!("mpv IPC write failed: {e}"))?;
        let _ = writer.flush();

        // Read lines until we get the response matching req_id
        let mut matched = Value::Null;
        for _ in 0..96 {
            let mut buf = String::new();
            match reader.read_line(&mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    if let Ok(v) = serde_json::from_str::<Value>(buf.trim()) {
                        if v.get("request_id").and_then(|r| r.as_u64()) == Some(req_id) {
                            matched = v;
                            break;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        results.push(matched);
    }

    Ok(results)
}

pub fn run_ipc_command(cmd: Value) -> Result<Value, String> {
    let pipe = {
        let guard = session_lock()
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        guard
            .as_ref()
            .map(|s| s.pipe_path.clone())
            .ok_or_else(|| "No active mpv playback session".to_string())?
    };
    let mut res = send_ipc_commands(&pipe, &[cmd])?;
    Ok(res.pop().unwrap_or(Value::Null))
}

pub fn poll_mpv_state() -> MpvStateSnapshot {
    let (pipe, alive, video_h, main_h) = {
        let mut guard = match session_lock().lock() {
            Ok(g) => g,
            Err(_) => return MpvStateSnapshot::default(),
        };
        let Some(sess) = guard.as_mut() else {
            return MpvStateSnapshot::default();
        };
        let exited = sess.child.try_wait().ok().flatten().is_some();
        (sess.pipe_path.clone(), !exited, sess.video_hwnd, sess.main_hwnd)
    };

    if !alive {
        stop_mpv();
        return MpvStateSnapshot {
            active: false,
            error: Some("mpv process exited".to_string()),
            ..Default::default()
        };
    }

    #[cfg(windows)]
    unsafe {
        if video_h != 0 && main_h != 0 {
            let mut mr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let mut vr = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let next = GetWindow(main_h as HWND, GW_HWNDNEXT);
            let _ = GetWindowRect(main_h as HWND, &mut mr);
            let _ = GetWindowRect(video_h as HWND, &mut vr);
            let moved = mr.left != vr.left
                || mr.top != vr.top
                || mr.right != vr.right
                || mr.bottom != vr.bottom;
            if next != (video_h as HWND) || moved {
                sync_hwnd_pair(video_h, main_h);
            }
        }
    }

    let queries = [
        json!(["get_property", "time-pos"]),
        json!(["get_property", "duration"]),
        json!(["get_property", "demuxer-cache-time"]),
        json!(["get_property", "pause"]),
        json!(["get_property", "paused-for-cache"]),
        json!(["get_property", "eof-reached"]),
        json!(["get_property", "volume"]),
        json!(["get_property", "mute"]),
        json!(["get_property", "speed"]),
        json!(["get_property", "video-params/w"]),
        json!(["get_property", "video-params/h"]),
        json!(["get_property", "track-list"]),
        json!(["get_property", "core-idle"]),
        json!(["get_property", "chapter-list"]),
    ];

    let Ok(res) = send_ipc_commands(&pipe, &queries) else {
        return MpvStateSnapshot {
            active: true,
            buffering: true,
            ..Default::default()
        };
    };

    let data = |idx: usize| -> &Value {
        res.get(idx)
            .and_then(|v| v.get("data"))
            .unwrap_or(&Value::Null)
    };

    let current_time = data(0).as_f64().unwrap_or(0.0);
    let duration = data(1).as_f64().unwrap_or(0.0);
    let buffered_end = data(2).as_f64().unwrap_or(current_time);
    let paused = data(3).as_bool().unwrap_or(false);
    let paused_for_cache = data(4).as_bool().unwrap_or(false);
    let eof_reached = data(5).as_bool().unwrap_or(false);
    let volume = data(6).as_f64().unwrap_or(100.0);
    let muted = data(7).as_bool().unwrap_or(false);
    let speed = data(8).as_f64().unwrap_or(1.0);
    let video_width = data(9).as_i64().unwrap_or(0);
    let video_height = data(10).as_i64().unwrap_or(0);
    let core_idle = data(12).as_bool().unwrap_or(false);

    let mut audio_tracks = Vec::new();
    let mut sub_tracks = Vec::new();
    if let Some(arr) = data(11).as_array() {
        for item in arr {
            let ttype = item["type"].as_str().unwrap_or_default().to_string();
            if ttype != "audio" && ttype != "sub" {
                continue;
            }
            let id = item["id"].as_i64().unwrap_or(0);
            let lang = item["lang"].as_str().unwrap_or_default().to_string();
            let title = item["title"].as_str().unwrap_or_default().to_string();
            let codec = item["codec"].as_str().unwrap_or_default().to_string();
            let selected = item["selected"].as_bool().unwrap_or(false);
            let external = item["external"].as_bool().unwrap_or(false);
            let display_title = if !title.is_empty() {
                title
            } else if !lang.is_empty() {
                lang.to_uppercase()
            } else {
                format!("Track {id}")
            };
            let track = MpvTrackItem {
                id,
                track_type: ttype.clone(),
                title: display_title,
                lang,
                codec,
                selected,
                external,
            };
            if ttype == "audio" {
                audio_tracks.push(track);
            } else {
                sub_tracks.push(track);
            }
        }
    }

    let mut chapters: Vec<MpvChapterItem> = Vec::new();
    if let Some(arr) = data(13).as_array() {
        for item in arr {
            let Some(start_sec) = item["time"].as_f64() else {
                continue;
            };
            if !start_sec.is_finite() || start_sec < 0.0 {
                continue;
            }
            let title = item["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            chapters.push(MpvChapterItem {
                start_ms: (start_sec * 1000.0).round() as i64,
                end_ms: None,
                title,
            });
        }
        chapters.sort_by_key(|c| c.start_ms);
        for i in 0..chapters.len() {
            if let Some(next_start) = chapters.get(i + 1).map(|c| c.start_ms) {
                if next_start > chapters[i].start_ms {
                    chapters[i].end_ms = Some(next_start);
                }
            }
        }
    }

    let buffering = paused_for_cache || (!paused && core_idle && !eof_reached) || (duration <= 0.0 && video_width == 0);

    MpvStateSnapshot {
        active: true,
        current_time,
        duration,
        buffered_end,
        paused,
        buffering,
        eof_reached,
        volume,
        muted,
        speed,
        video_width,
        video_height,
        audio_tracks,
        sub_tracks,
        chapters,
        error: None,
    }
}
