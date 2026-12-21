use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

pub const TRAY_STOP_PLAYBACK_EVENT: &str = "tray://stop-playback";
pub const TRAY_TOGGLE_PLAY_EVENT: &str = "tray://toggle-play";
const SETTINGS_FILE_NAME: &str = "desktop_tray.json";

pub const AUTOSTART_RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const AUTOSTART_VALUE_NAME: &str = "QuernWindows";
pub const START_MINIMIZED_FLAG: &str = "--start-minimized";

const MENU_ID_OPEN: &str = "tray_open";
const MENU_ID_TOGGLE_PLAY: &str = "tray_toggle_play";
const MENU_ID_QUIT: &str = "tray_quit";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TraySettings {
    #[serde(default)]
    pub close_to_tray: bool,
    #[serde(default)]
    pub keep_playing_in_tray: bool,
    #[serde(default)]
    pub start_with_windows: bool,
    #[serde(default)]
    pub tray_notice_shown: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloseDecision {
    Quit,
    HideToTray {
        stop_playback: bool,
        show_notice: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayStrings {
    pub open: String,
    pub pause: String,
    pub resume: String,
    pub pause_resume: String,
    pub quit: String,
    pub first_hide_notice: String,
    #[serde(default)]
    pub is_rtl: bool,
}

impl Default for TrayStrings {
    fn default() -> Self {
        resolve_tray_strings("en")
    }
}

/// Built-in fallback table so the tray menu and first-hide notice are localized
/// even before the webview pushes live strings (e.g. `--start-minimized` launch).
pub fn resolve_tray_strings(lang: &str) -> TrayStrings {
    let code = lang
        .trim()
        .to_ascii_lowercase()
        .split(['-', '_'])
        .next()
        .unwrap_or("en")
        .to_string();
    match code.as_str() {
        "ar" | "arabic" => TrayStrings {
            open: "فتح Quern".into(),
            pause: "إيقاف مؤقت".into(),
            resume: "استئناف".into(),
            pause_resume: "إيقاف مؤقت / استئناف".into(),
            quit: "إنهاء".into(),
            first_hide_notice: "لا يزال Quern يعمل في شريط النظام.\nانقر على أيقونة الشريط لإعادة الفتح، أو انقر بزر الماوس الأيمن واختر إنهاء للخروج.".into(),
            is_rtl: true,
        },
        "fr" | "french" => TrayStrings {
            open: "Ouvrir Quern".into(),
            pause: "Pause".into(),
            resume: "Reprendre".into(),
            pause_resume: "Pause / Reprendre".into(),
            quit: "Quitter".into(),
            first_hide_notice: "Quern continue de fonctionner dans la zone de notification.\nCliquez sur l'icône pour rouvrir, ou faites un clic droit puis Quitter.".into(),
            is_rtl: false,
        },
        "es" | "spanish" => TrayStrings {
            open: "Abrir Quern".into(),
            pause: "Pausar".into(),
            resume: "Reanudar".into(),
            pause_resume: "Pausar / Reanudar".into(),
            quit: "Salir".into(),
            first_hide_notice: "Quern sigue ejecutándose en la bandeja del sistema.\nHaz clic en el icono para volver a abrirlo, o clic derecho y Salir.".into(),
            is_rtl: false,
        },
        "de" | "german" => TrayStrings {
            open: "Quern öffnen".into(),
            pause: "Pause".into(),
            resume: "Fortsetzen".into(),
            pause_resume: "Pause / Fortsetzen".into(),
            quit: "Beenden".into(),
            first_hide_notice: "Quern läuft im Infobereich weiter.\nKlicke auf das Symbol zum Öffnen oder rechtsklicke und wähle Beenden.".into(),
            is_rtl: false,
        },
        "tr" | "turkish" => TrayStrings {
            open: "Quern'ü Aç".into(),
            pause: "Duraklat".into(),
            resume: "Devam Et".into(),
            pause_resume: "Duraklat / Devam Et".into(),
            quit: "Çık".into(),
            first_hide_notice: "Quern sistem tepsisinde çalışmaya devam ediyor.\nYeniden açmak için simgeye tıklayın veya sağ tıklayıp Çık'ı seçin.".into(),
            is_rtl: false,
        },
        "ru" | "russian" => TrayStrings {
            open: "Открыть Quern".into(),
            pause: "Пауза".into(),
            resume: "Продолжить".into(),
            pause_resume: "Пауза / Продолжить".into(),
            quit: "Выход".into(),
            first_hide_notice: "Quern продолжает работать в системном трее.\nНажмите на значок, чтобы открыть окно, или щёлкните правой кнопкой и выберите «Выход».".into(),
            is_rtl: false,
        },
        "pt" | "portuguese" => TrayStrings {
            open: "Abrir Quern".into(),
            pause: "Pausar".into(),
            resume: "Retomar".into(),
            pause_resume: "Pausar / Retomar".into(),
            quit: "Sair".into(),
            first_hide_notice: "O Quern continua em execução na bandeja do sistema.\nClique no ícone para reabrir ou clique com o botão direito e escolha Sair.".into(),
            is_rtl: false,
        },
        _ => TrayStrings {
            open: "Open Quern".into(),
            pause: "Pause".into(),
            resume: "Resume".into(),
            pause_resume: "Pause / Resume".into(),
            quit: "Quit".into(),
            first_hide_notice: "Quern is still running in the system tray.\nClick the tray icon to reopen, or right-click and choose Quit to exit.".into(),
            is_rtl: false,
        },
    }
}

struct TrayRuntime {
    open_item: Option<MenuItem<Wry>>,
    toggle_item: Option<MenuItem<Wry>>,
    quit_item: Option<MenuItem<Wry>>,
    strings: TrayStrings,
    playback_active: bool,
    paused: bool,
}

static RUNTIME: OnceLock<Mutex<TrayRuntime>> = OnceLock::new();
static ALLOW_CLOSE: AtomicBool = AtomicBool::new(false);

fn runtime() -> &'static Mutex<TrayRuntime> {
    RUNTIME.get_or_init(|| {
        Mutex::new(TrayRuntime {
            open_item: None,
            toggle_item: None,
            quit_item: None,
            strings: TrayStrings::default(),
            playback_active: false,
            paused: false,
        })
    })
}

fn settings_path(dir: &Path) -> PathBuf {
    dir.join(SETTINGS_FILE_NAME)
}

pub fn load_settings(dir: &Path) -> TraySettings {
    fs::read_to_string(settings_path(dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_settings(dir: &Path, settings: &TraySettings) {
    let _ = fs::create_dir_all(dir);
    let path = settings_path(dir);
    let tmp = dir.join(format!("{SETTINGS_FILE_NAME}.tmp"));
    if let Ok(raw) = serde_json::to_string_pretty(settings) {
        if fs::write(&tmp, raw).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

pub fn is_allow_close() -> bool {
    ALLOW_CLOSE.load(Ordering::SeqCst)
}

pub fn set_allow_close(allow: bool) {
    ALLOW_CLOSE.store(allow, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested)
// ---------------------------------------------------------------------------

pub fn build_autostart_command(exe_path: &str) -> String {
    let clean = exe_path.trim().trim_matches('"');
    format!("\"{clean}\" {START_MINIMIZED_FLAG}")
}

pub fn args_include_start_minimized(args: &[String]) -> bool {
    args.iter()
        .any(|a| a.trim().eq_ignore_ascii_case(START_MINIMIZED_FLAG))
}

pub fn should_hide_on_launch(args: &[String], safe_mode_active: bool, tray_ready: bool) -> bool {
    !safe_mode_active && tray_ready && args_include_start_minimized(args)
}

/// Computes `MessageBoxW` style flags, enabling RTL reading and right-alignment for Arabic.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn notice_message_box_flags(is_rtl: bool) -> u32 {
    // MB_OK (0) | MB_ICONINFORMATION (0x40) | MB_SETFOREGROUND (0x10000)
    // MB_RIGHT (0x80000) | MB_RTLREADING (0x100000)
    let base = 0x0000_0040u32 | 0x0001_0000u32;
    if is_rtl {
        base | 0x0008_0000u32 | 0x0010_0000u32
    } else {
        base
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutostartHealDecision {
    NoOp,
    Rewrite(String),
}

/// Pure decision function for startup autostart self-healing:
/// - Never touches the registry when `start_with_windows` is false, Safe Mode is active,
///   or running a dev build (`debug_assertions`).
/// - Rewrites only when the Run value is missing or does not match the current exe command.
pub fn decide_autostart_self_heal(
    start_with_windows: bool,
    safe_mode_active: bool,
    is_debug_build: bool,
    current_registry_value: Option<&str>,
    current_exe_path: &str,
) -> AutostartHealDecision {
    if !start_with_windows || safe_mode_active || is_debug_build {
        return AutostartHealDecision::NoOp;
    }
    let clean_exe = current_exe_path.trim().trim_matches('"');
    if clean_exe.is_empty() {
        return AutostartHealDecision::NoOp;
    }
    let expected = build_autostart_command(clean_exe);
    match current_registry_value.map(str::trim) {
        Some(existing) if existing.eq_ignore_ascii_case(&expected) => AutostartHealDecision::NoOp,
        _ => AutostartHealDecision::Rewrite(expected),
    }
}

pub fn decide_close_action(
    close_to_tray: bool,
    keep_playing_in_tray: bool,
    playback_active: bool,
    tray_notice_shown: bool,
) -> CloseDecision {
    if !close_to_tray {
        return CloseDecision::Quit;
    }
    CloseDecision::HideToTray {
        stop_playback: playback_active && !keep_playing_in_tray,
        show_notice: !tray_notice_shown,
    }
}

pub fn is_playback_active() -> bool {
    runtime()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .playback_active
}

// ---------------------------------------------------------------------------
// Per-user HKCU Run registry helper (no admin rights, removable)
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
pub fn set_autostart_registry(enabled: bool, exe_path: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey = to_wide(AUTOSTART_RUN_SUBKEY);
    let value_name = to_wide(AUTOSTART_VALUE_NAME);
    let mut hkey: HKEY = std::ptr::null_mut();

    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_status != 0 {
        return Err(format!("Failed opening HKCU Run key (code {open_status})"));
    }

    let result = if enabled {
        let cmd = to_wide(&build_autostart_command(exe_path));
        let byte_len = (cmd.len() * 2) as u32;
        let status = unsafe {
            RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                cmd.as_ptr() as *const u8,
                byte_len,
            )
        };
        if status == 0 {
            Ok(())
        } else {
            Err(format!("Failed writing autostart registry value (code {status})"))
        }
    } else {
        let status = unsafe { RegDeleteValueW(hkey, value_name.as_ptr()) };
        if status == 0 || status == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(format!("Failed removing autostart registry value (code {status})"))
        }
    };

    unsafe {
        let _ = RegCloseKey(hkey);
    }
    result
}

#[cfg(not(windows))]
pub fn set_autostart_registry(_enabled: bool, _exe_path: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
pub fn read_autostart_registry_value() -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
        REG_EXPAND_SZ, REG_SZ,
    };

    let subkey = to_wide(AUTOSTART_RUN_SUBKEY);
    let value_name = to_wide(AUTOSTART_VALUE_NAME);
    let mut hkey: HKEY = std::ptr::null_mut();

    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        )
    };
    if open_status != 0 {
        return None;
    }

    let mut value_type: u32 = 0;
    let mut data_len: u32 = 0;
    let size_status = unsafe {
        RegQueryValueExW(
            hkey,
            value_name.as_ptr(),
            std::ptr::null_mut(),
            &mut value_type,
            std::ptr::null_mut(),
            &mut data_len,
        )
    };
    if size_status != 0 || data_len == 0 || (value_type != REG_SZ && value_type != REG_EXPAND_SZ) {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        return None;
    }

    let mut buf = vec![0u16; (data_len as usize).div_ceil(2)];
    let read_status = unsafe {
        RegQueryValueExW(
            hkey,
            value_name.as_ptr(),
            std::ptr::null_mut(),
            &mut value_type,
            buf.as_mut_ptr() as *mut u8,
            &mut data_len,
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if read_status != 0 {
        return None;
    }
    let u16_len = (data_len as usize) / 2;
    let slice = &buf[..u16_len.min(buf.len())];
    let trimmed_len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    Some(String::from_utf16_lossy(&slice[..trimmed_len]))
}

#[cfg(not(windows))]
pub fn read_autostart_registry_value() -> Option<String> {
    None
}

#[cfg(windows)]
pub fn is_autostart_registered() -> bool {
    read_autostart_registry_value()
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

#[cfg(not(windows))]
pub fn is_autostart_registered() -> bool {
    false
}

/// Restores the HKCU Run autostart value on release startup if a reinstall
/// removed it or moved the executable while `start_with_windows` stayed true.
pub fn self_heal_autostart_if_needed(dir: &Path, safe_mode_active: bool) {
    if cfg!(debug_assertions) || safe_mode_active {
        return;
    }
    let settings = load_settings(dir);
    if !settings.start_with_windows {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe_str = exe.to_string_lossy().to_string();
    let current_val = read_autostart_registry_value();
    if let AutostartHealDecision::Rewrite(_) = decide_autostart_self_heal(
        settings.start_with_windows,
        safe_mode_active,
        cfg!(debug_assertions),
        current_val.as_deref(),
        &exe_str,
    ) {
        let _ = set_autostart_registry(true, &exe_str);
    }
}

// ---------------------------------------------------------------------------
// One-time native non-blocking notice when hiding to tray
// ---------------------------------------------------------------------------

#[cfg(all(windows, not(test)))]
pub fn show_first_hide_notice_async() {
    use windows_sys::Win32::UI::WindowsAndMessaging::MessageBoxW;
    let (notice, is_rtl) = {
        let rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        (rt.strings.first_hide_notice.clone(), rt.strings.is_rtl)
    };
    let flags = notice_message_box_flags(is_rtl);
    let _ = std::thread::Builder::new()
        .name("quern-tray-notice".to_string())
        .spawn(move || {
            let title = to_wide("Quern");
            let body = to_wide(&notice);
            unsafe {
                let _ = MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), flags);
            }
        });
}

#[cfg(any(not(windows), test))]
pub fn show_first_hide_notice_async() {}

// ---------------------------------------------------------------------------
// Tray icon setup & actions
// ---------------------------------------------------------------------------

pub fn restore_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_label_for(strings: &TrayStrings, active: bool, paused: bool) -> String {
    if !active {
        strings.pause_resume.clone()
    } else if paused {
        strings.resume.clone()
    } else {
        strings.pause.clone()
    }
}

pub fn update_strings(next: TrayStrings) {
    let (open_item, toggle_item, quit_item, active, paused, strings) = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.strings = next.clone();
        (
            rt.open_item.clone(),
            rt.toggle_item.clone(),
            rt.quit_item.clone(),
            rt.playback_active,
            rt.paused,
            rt.strings.clone(),
        )
    };
    if let Some(item) = open_item {
        let _ = item.set_text(&strings.open);
    }
    if let Some(item) = toggle_item {
        let _ = item.set_text(toggle_label_for(&strings, active, paused));
    }
    if let Some(item) = quit_item {
        let _ = item.set_text(&strings.quit);
    }
}

pub fn update_playback_state(active: bool, paused: bool) {
    let (toggle_opt, label) = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.playback_active = active;
        rt.paused = paused;
        let lbl = toggle_label_for(&rt.strings, active, paused);
        (rt.toggle_item.clone(), lbl)
    };
    if let Some(item) = toggle_opt {
        let _ = item.set_text(label);
        let _ = item.set_enabled(active);
    }
}

pub fn quit_app_cleanly(app: &AppHandle, state_dir: &Path) {
    set_allow_close(true);
    if let Some(win) = app.get_webview_window("main") {
        // capture_and_save ignores hidden/minimized windows and preserves last normal bounds.
        crate::window_state::capture_and_save(&win, state_dir, true);
    }
    crate::window_state::flush_last_saved_state(state_dir);
    crate::smtc::clear_smtc();
    crate::mpv_player::stop_mpv();
    app.exit(0);
}

pub fn setup_tray(app: &AppHandle, state_dir: PathBuf, initial_lang: &str) -> tauri::Result<()> {
    let strings = resolve_tray_strings(initial_lang);
    let open_item = MenuItem::with_id(app, MENU_ID_OPEN, &strings.open, true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(
        app,
        MENU_ID_TOGGLE_PLAY,
        &strings.pause_resume,
        false,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, MENU_ID_QUIT, &strings.quit, true, None::<&str>)?;

    {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.open_item = Some(open_item.clone());
        rt.toggle_item = Some(toggle_item.clone());
        rt.quit_item = Some(quit_item.clone());
        rt.strings = strings;
    }

    let menu = Menu::with_items(app, &[&open_item, &toggle_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("quern-tray")
        .tooltip("Quern")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            MENU_ID_OPEN => restore_main_window(app_handle),
            MENU_ID_TOGGLE_PLAY => {
                if is_playback_active() {
                    let _ = app_handle.emit(TRAY_TOGGLE_PLAY_EVENT, ());
                }
            }
            MENU_ID_QUIT => quit_app_cleanly(app_handle, &state_dir),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                restore_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tray_tests {
    use super::*;

    #[test]
    fn autostart_command_quotes_exe_path_and_adds_flag() {
        assert_eq!(
            build_autostart_command(r"C:\Program Files\Quern\quern-windows.exe"),
            r#""C:\Program Files\Quern\quern-windows.exe" --start-minimized"#
        );
        assert_eq!(
            build_autostart_command(r#""C:\Quern\app.exe""#),
            r#""C:\Quern\app.exe" --start-minimized"#
        );
    }

    #[test]
    fn start_minimized_flag_respects_safe_mode_and_tray_ready() {
        let args = vec![
            "quern-windows.exe".to_string(),
            "--start-minimized".to_string(),
        ];
        assert!(args_include_start_minimized(&args));
        assert!(should_hide_on_launch(&args, false, true));
        // Safe Mode -> never hide on launch
        assert!(!should_hide_on_launch(&args, true, true));
        // Tray icon failed to build -> never hide on launch (app would become invisible)
        assert!(!should_hide_on_launch(&args, false, false));
        assert!(!should_hide_on_launch(&["quern-windows.exe".to_string()], false, true));
    }

    #[test]
    fn tray_strings_cover_all_8_locales_and_rtl_flags() {
        for lang in ["en", "ar", "fr", "es", "de", "tr", "ru", "pt"] {
            let s = resolve_tray_strings(lang);
            assert!(!s.open.is_empty(), "empty open for {lang}");
            assert!(!s.pause.is_empty(), "empty pause for {lang}");
            assert!(!s.resume.is_empty(), "empty resume for {lang}");
            assert!(!s.pause_resume.is_empty(), "empty pause_resume for {lang}");
            assert!(!s.quit.is_empty(), "empty quit for {lang}");
            assert!(!s.first_hide_notice.is_empty(), "empty notice for {lang}");
            assert_eq!(s.is_rtl, lang == "ar");
        }
        let ltr = notice_message_box_flags(false);
        let rtl = notice_message_box_flags(true);
        assert_eq!(ltr & 0x0018_0000, 0);
        assert_eq!(rtl & 0x0008_0000, 0x0008_0000); // MB_RIGHT
        assert_eq!(rtl & 0x0010_0000, 0x0010_0000); // MB_RTLREADING
    }

    #[test]
    fn close_decision_respects_defaults_playback_and_notice() {
        // Default OFF -> always quit
        assert_eq!(decide_close_action(false, false, false, false), CloseDecision::Quit);
        assert_eq!(decide_close_action(false, true, true, true), CloseDecision::Quit);

        // Close to tray ON, playing, keepPlaying OFF -> hide & stop playback, show first-time notice
        assert_eq!(
            decide_close_action(true, false, true, false),
            CloseDecision::HideToTray {
                stop_playback: true,
                show_notice: true,
            }
        );

        // Close to tray ON, playing, keepPlaying ON, notice already shown -> hide & keep playing
        assert_eq!(
            decide_close_action(true, true, true, true),
            CloseDecision::HideToTray {
                stop_playback: false,
                show_notice: false,
            }
        );

        // Close to tray ON, not playing -> hide, no stop needed
        assert_eq!(
            decide_close_action(true, false, false, true),
            CloseDecision::HideToTray {
                stop_playback: false,
                show_notice: false,
            }
        );
    }

    #[test]
    fn settings_default_both_toggles_off() {
        let s = TraySettings::default();
        assert!(!s.close_to_tray);
        assert!(!s.keep_playing_in_tray);
        assert!(!s.start_with_windows);
        assert!(!s.tray_notice_shown);
    }

    #[test]
    fn autostart_self_heal_decision_covers_all_guards() {
        let exe = r"C:\Program Files\Quern\quern-windows.exe";
        let expected = r#""C:\Program Files\Quern\quern-windows.exe" --start-minimized"#;

        // Setting OFF -> never creates or rewrites
        assert_eq!(
            decide_autostart_self_heal(false, false, false, None, exe),
            AutostartHealDecision::NoOp
        );
        // Safe Mode ON -> never rewrites
        assert_eq!(
            decide_autostart_self_heal(true, true, false, None, exe),
            AutostartHealDecision::NoOp
        );
        // Dev build (debug_assertions) -> never rewrites
        assert_eq!(
            decide_autostart_self_heal(true, false, true, None, exe),
            AutostartHealDecision::NoOp
        );
        // Missing registry value (e.g. removed by uninstaller during reinstall) -> rewrites
        assert_eq!(
            decide_autostart_self_heal(true, false, false, None, exe),
            AutostartHealDecision::Rewrite(expected.to_string())
        );
        // Stale exe path -> rewrites
        assert_eq!(
            decide_autostart_self_heal(
                true,
                false,
                false,
                Some(r#""C:\Old\quern-windows.exe" --start-minimized"#),
                exe
            ),
            AutostartHealDecision::Rewrite(expected.to_string())
        );
        // Missing --start-minimized flag -> rewrites
        assert_eq!(
            decide_autostart_self_heal(
                true,
                false,
                false,
                Some(r#""C:\Program Files\Quern\quern-windows.exe""#),
                exe
            ),
            AutostartHealDecision::Rewrite(expected.to_string())
        );
        // Already matching (including case-insensitive Windows path) -> NoOp
        assert_eq!(
            decide_autostart_self_heal(
                true,
                false,
                false,
                Some(r#""c:\program files\quern\quern-windows.exe" --start-minimized"#),
                exe
            ),
            AutostartHealDecision::NoOp
        );
    }
}
