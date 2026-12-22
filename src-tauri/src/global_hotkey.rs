//! 系统级全局快捷键（Windows 原生 RegisterHotKey 专用消息线程，零额外第三方依赖）。
//! 即使主窗口最小化到系统托盘且 WebView2 已 TrySuspend 挂起，仍可在任意应用前景下触发：
//! - 播放/暂停、音量加减直接由 Rust 引擎无唤醒执行；
//! - 上一首/下一首/桌面歌词开关/喜欢当前歌曲通过 monitor::emit_to_frontend 投递。

use std::collections::HashMap;
use std::sync::OnceLock;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::db;
use crate::AppState;

pub const GLOBAL_ACTIONS: [&str; 7] = [
    "playPause",
    "prevTrack",
    "nextTrack",
    "volumeUp",
    "volumeDown",
    "toggleDesktopLyrics",
    "likeCurrent",
];

pub fn default_bindings() -> HashMap<String, String> {
    HashMap::from([
        ("playPause".into(), "Mod+Alt+KeyP".into()),
        ("prevTrack".into(), "Mod+Alt+ArrowLeft".into()),
        ("nextTrack".into(), "Mod+Alt+ArrowRight".into()),
        ("volumeUp".into(), "Mod+Alt+ArrowUp".into()),
        ("volumeDown".into(), "Mod+Alt+ArrowDown".into()),
        ("toggleDesktopLyrics".into(), "Mod+Alt+KeyL".into()),
        ("likeCurrent".into(), "Mod+Alt+KeyH".into()),
    ])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalHotkeysConfig {
    pub enabled: bool,
    pub bindings: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalHotkeysStatus {
    pub supported: bool,
    pub enabled: bool,
    pub bindings: HashMap<String, String>,
    pub failed: Vec<String>,
}

fn load_config_from_db(conn: &rusqlite::Connection) -> GlobalHotkeysConfig {
    let enabled = db::get_setting(conn, "global_hotkeys_enabled").as_deref() == Some("true");
    let mut bindings = default_bindings();
    if let Some(raw) = db::get_setting(conn, "global_hotkeys_map") {
        if let Ok(parsed) = serde_json::from_str::<HashMap<String, String>>(&raw) {
            for action in GLOBAL_ACTIONS {
                if let Some(v) = parsed.get(action) {
                    bindings.insert(action.to_string(), v.trim().to_string());
                }
            }
        }
    }
    GlobalHotkeysConfig { enabled, bindings }
}

fn save_config_to_db(conn: &rusqlite::Connection, cfg: &GlobalHotkeysConfig) {
    db::set_setting(
        conn,
        "global_hotkeys_enabled",
        if cfg.enabled { "true" } else { "false" },
    );
    if let Ok(raw) = serde_json::to_string(&cfg.bindings) {
        db::set_setting(conn, "global_hotkeys_map", &raw);
    }
}

/// 将前端规范组合键字符串（如 "Mod+Alt+KeyP"、"Ctrl+Shift+F9"）解析为 Win32 (modifiers, virtual_key)。
/// 强制要求全局热键携带至少一个修饰键，或使用 F1-F12 / 媒体键，防止误绑单字母/空格劫持全系统输入。
pub fn parse_combo_win32(combo: &str) -> Option<(u32, u32)> {
    const MOD_ALT: u32 = 0x0001;
    const MOD_CONTROL: u32 = 0x0002;
    const MOD_SHIFT: u32 = 0x0004;
    const MOD_WIN: u32 = 0x0008;
    const MOD_NOREPEAT: u32 = 0x4000;

    let combo = combo.trim();
    if combo.is_empty() {
        return None;
    }
    let mut mods: u32 = 0;
    let mut main_key: Option<&str> = None;
    for part in combo.split('+') {
        let p = part.trim();
        match p {
            "Mod" | "Ctrl" | "Control" => mods |= MOD_CONTROL,
            "Alt" => mods |= MOD_ALT,
            "Shift" => mods |= MOD_SHIFT,
            "Win" | "Meta" | "Super" => mods |= MOD_WIN,
            "" => {}
            other => main_key = Some(other),
        }
    }
    let key = main_key?;
    let vk: u32 = match key {
        k if k.starts_with("Key") && k.len() == 4 => {
            let b = k.as_bytes()[3].to_ascii_uppercase();
            if b.is_ascii_uppercase() {
                b as u32
            } else {
                return None;
            }
        }
        k if k.starts_with("Digit") && k.len() == 6 => {
            let b = k.as_bytes()[5];
            if b.is_ascii_digit() {
                b as u32
            } else {
                return None;
            }
        }
        k if k.starts_with("Numpad") && k.len() == 7 => {
            let b = k.as_bytes()[6];
            if b.is_ascii_digit() {
                0x60 + (b - b'0') as u32
            } else {
                return None;
            }
        }
        "F1" => 0x70,
        "F2" => 0x71,
        "F3" => 0x72,
        "F4" => 0x73,
        "F5" => 0x74,
        "F6" => 0x75,
        "F7" => 0x76,
        "F8" => 0x77,
        "F9" => 0x78,
        "F10" => 0x79,
        "F11" => 0x7A,
        "F12" => 0x7B,
        "Space" => 0x20,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Minus" => 0xBD,
        "Equal" => 0xBB,
        "BracketLeft" => 0xDB,
        "BracketRight" => 0xDD,
        "Backslash" => 0xDC,
        "Semicolon" => 0xBA,
        "Quote" => 0xDE,
        "Comma" => 0xBC,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backquote" => 0xC0,
        "MediaTrackNext" => 0xB0,
        "MediaTrackPrevious" => 0xB1,
        "MediaStop" => 0xB2,
        "MediaPlayPause" => 0xB3,
        _ => return None,
    };

    let is_fn_or_media = (0x70..=0x7B).contains(&vk) || (0xB0..=0xB3).contains(&vk);
    if mods == 0 && !is_fn_or_media {
        return None;
    }
    Some((mods | MOD_NOREPEAT, vk))
}

fn dispatch_action(app: &AppHandle, action: &str) {
    let Some(st) = app.try_state::<AppState>() else {
        return;
    };
    match action {
        "playPause" => {
            if st.engine.current.read().is_some() {
                st.engine.toggle();
            } else {
                crate::webview_suspend::emit_to_frontend(
                    app,
                    "media://control",
                    serde_json::json!({ "action": "toggle" }),
                    true,
                );
            }
        }
        "volumeUp" | "volumeDown" => {
            let delta = if action == "volumeUp" { 0.05f32 } else { -0.05f32 };
            let next = (st.engine.volume() + delta).clamp(0.0, 1.0);
            let next = (next * 100.0).round() / 100.0;
            st.engine.set_volume(next);
            {
                let conn = st.db.lock();
                db::set_setting(&conn, "volume", &format!("{next:.3}"));
            }
            // 不强制唤醒已挂起的 WebView；仅在主窗活跃时同步界面滑块
            crate::webview_suspend::emit_to_frontend(
                app,
                "media://control",
                serde_json::json!({ "action": "volume_sync", "value": next }),
                false,
            );
        }
        "prevTrack" => {
            crate::webview_suspend::emit_to_frontend(
                app,
                "media://control",
                serde_json::json!({ "action": "prev" }),
                true,
            );
        }
        "nextTrack" => {
            crate::webview_suspend::emit_to_frontend(
                app,
                "media://control",
                serde_json::json!({ "action": "next" }),
                true,
            );
        }
        "toggleDesktopLyrics" => {
            crate::webview_suspend::emit_to_frontend(
                app,
                "media://control",
                serde_json::json!({ "action": "dlyrics_toggle" }),
                true,
            );
        }
        "likeCurrent" => {
            crate::webview_suspend::emit_to_frontend(
                app,
                "media://control",
                serde_json::json!({ "action": "like_current" }),
                true,
            );
        }
        _ => {}
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use std::sync::mpsc;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY,
    };

    const WM_APP_RELOAD: u32 = WM_APP + 11;

    extern "system" {
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> i32;
    }

    struct HotkeyRuntime {
        tid: u32,
        desired: Mutex<GlobalHotkeysConfig>,
        status: Mutex<GlobalHotkeysStatus>,
        pending_reply: Mutex<Option<mpsc::Sender<GlobalHotkeysStatus>>>,
    }

    static RUNTIME: OnceLock<HotkeyRuntime> = OnceLock::new();

    fn apply_on_thread(
        cfg: &GlobalHotkeysConfig,
        registered_ids: &mut Vec<(i32, String)>,
    ) -> GlobalHotkeysStatus {
        for (id, _) in registered_ids.drain(..) {
            unsafe {
                let _ = UnregisterHotKey(std::ptr::null_mut(), id);
            }
        }
        let mut failed = Vec::new();
        if cfg.enabled {
            for (idx, action) in GLOBAL_ACTIONS.iter().enumerate() {
                let id = (idx as i32) + 1;
                let combo = cfg.bindings.get(*action).map(|s| s.as_str()).unwrap_or("");
                if combo.trim().is_empty() {
                    continue;
                }
                match parse_combo_win32(combo) {
                    Some((mods, vk)) => {
                        let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), id, mods, vk) != 0 };
                        if ok {
                            registered_ids.push((id, (*action).to_string()));
                        } else {
                            failed.push((*action).to_string());
                        }
                    }
                    None => {
                        failed.push((*action).to_string());
                    }
                }
            }
        }
        GlobalHotkeysStatus {
            supported: true,
            enabled: cfg.enabled,
            bindings: cfg.bindings.clone(),
            failed,
        }
    }

    static HOTKEY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn init_locked(app: AppHandle) {
        if RUNTIME.get().is_some() {
            return;
        }
        let initial_cfg = {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            load_config_from_db(&conn)
        };
        let (tx, rx) = mpsc::sync_channel::<(u32, GlobalHotkeysStatus)>(1);
        let init_cfg_for_thread = initial_cfg.clone();
        let app_for_thread = app.clone();

        std::thread::Builder::new()
            .name("rm-global-hotkey".into())
            .spawn(move || {
                // 强制初始化线程消息队列，确保外部 PostThreadMessageW 永不丢失
                let mut msg = MSG::default();
                unsafe {
                    let _ = PeekMessageW(&mut msg, Some(HWND::default()), 0, 0, PM_NOREMOVE);
                }
                let tid = unsafe { GetCurrentThreadId() };
                let mut registered_ids: Vec<(i32, String)> = Vec::new();
                let st0 = apply_on_thread(&init_cfg_for_thread, &mut registered_ids);
                let _ = tx.send((tid, st0));

                loop {
                    let r = unsafe { GetMessageW(&mut msg, Some(HWND::default()), 0, 0) };
                    if r.0 <= 0 {
                        break;
                    }
                    if msg.message == WM_HOTKEY {
                        let id = msg.wParam.0 as i32;
                        if let Some((_, action)) = registered_ids.iter().find(|(i, _)| *i == id) {
                            dispatch_action(&app_for_thread, action);
                        }
                    } else if msg.message == WM_APP_RELOAD {
                        if let Some(rt) = RUNTIME.get() {
                            let cfg = rt.desired.lock().clone();
                            let next_status = apply_on_thread(&cfg, &mut registered_ids);
                            *rt.status.lock() = next_status.clone();
                            if let Some(reply) = rt.pending_reply.lock().take() {
                                let _ = reply.send(next_status);
                            }
                        }
                    }
                }
                for (id, _) in registered_ids.drain(..) {
                    unsafe {
                        let _ = UnregisterHotKey(std::ptr::null_mut(), id);
                    }
                }
            })
            .ok();

        if let Ok((tid, st0)) = rx.recv() {
            let _ = RUNTIME.set(HotkeyRuntime {
                tid,
                desired: Mutex::new(initial_cfg),
                status: Mutex::new(st0),
                pending_reply: Mutex::new(None),
            });
        }
    }

    pub fn init(app: AppHandle) {
        let _guard = HOTKEY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_locked(app);
    }

    pub fn current_status(app: &AppHandle) -> GlobalHotkeysStatus {
        if let Some(rt) = RUNTIME.get() {
            return rt.status.lock().clone();
        }
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let cfg = load_config_from_db(&conn);
        GlobalHotkeysStatus {
            supported: true,
            enabled: cfg.enabled,
            bindings: cfg.bindings,
            failed: vec![],
        }
    }

    pub fn update(app: &AppHandle, cfg: GlobalHotkeysConfig) -> GlobalHotkeysStatus {
        let _guard = HOTKEY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            save_config_to_db(&conn, &cfg);
        }
        if RUNTIME.get().is_none() {
            init_locked(app.clone());
        }
        let Some(rt) = RUNTIME.get() else {
            return GlobalHotkeysStatus {
                supported: false,
                enabled: cfg.enabled,
                bindings: cfg.bindings,
                failed: vec![],
            };
        };
        let (tx, rx) = mpsc::channel();
        *rt.desired.lock() = cfg.clone();
        *rt.pending_reply.lock() = Some(tx);
        unsafe {
            let _ = PostThreadMessageW(rt.tid, WM_APP_RELOAD, WPARAM(0), LPARAM(0));
        }
        rx.recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or_else(|_| rt.status.lock().clone())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn init(_app: AppHandle) {}

    pub fn current_status(app: &AppHandle) -> GlobalHotkeysStatus {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let cfg = load_config_from_db(&conn);
        GlobalHotkeysStatus {
            supported: false,
            enabled: false,
            bindings: cfg.bindings,
            failed: vec![],
        }
    }

    pub fn update(app: &AppHandle, cfg: GlobalHotkeysConfig) -> GlobalHotkeysStatus {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        save_config_to_db(&conn, &cfg);
        GlobalHotkeysStatus {
            supported: false,
            enabled: false,
            bindings: cfg.bindings,
            failed: vec![],
        }
    }
}

pub use imp::{current_status, init, update};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_win32_combos() {
        let (mods, vk) = parse_combo_win32("Mod+Alt+KeyP").expect("valid");
        assert_eq!(mods, 0x0002 | 0x0001 | 0x4000);
        assert_eq!(vk, b'P' as u32);

        let (mods, vk) = parse_combo_win32("Ctrl+Shift+ArrowRight").expect("valid");
        assert_eq!(mods, 0x0002 | 0x0004 | 0x4000);
        assert_eq!(vk, 0x27);

        // 功能键允许裸绑；单字母/空格禁止裸绑以免劫持全局打字
        assert!(parse_combo_win32("F9").is_some());
        assert!(parse_combo_win32("Space").is_none());
        assert!(parse_combo_win32("KeyP").is_none());
    }
}
