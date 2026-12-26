//! 桌面歌词窗口生命周期、几何持久化、托管状态与 Linux 菜单栏歌词文件桥接。
//! 脱离 IPC `commands` 层，供 `main.rs`、`media_control`、`commands::desktop_lyrics` 共享调用。

use std::sync::atomic::Ordering;
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::db;
use crate::AppState;

static DLYRICS_GEOM_TX: Mutex<Option<Sender<()>>> = Mutex::new(None);
static DLYRICS_OP_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();

/// Explorer 激活任务栏时会把它移到同为 TOPMOST 的歌词上面。
/// 仅重排实际遮挡的任务栏，不夺焦点，也不覆盖用户的取消置顶选择。
#[cfg(windows)]
pub(crate) fn keep_above_taskbar(win: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindow, GetWindowLongW, GetWindowRect, IsWindowVisible,
        SetWindowPos, GWL_EXSTYLE, GW_HWNDPREV, HWND_TOPMOST, SWP_ASYNCWINDOWPOS,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_TOPMOST,
    };
    let Ok(raw) = win.hwnd() else { return };
    let hwnd = HWND(raw.0 as *mut _);
    unsafe {
        let mut lyrics = RECT::default();
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 == 0
            || GetWindowRect(hwnd, &mut lyrics).is_err()
        {
            return;
        }
        let mut above = hwnd;
        // 枚举期间窗口可能被销毁，限制遍历次数。
        for _ in 0..128 {
            let Ok(other) = GetWindow(above, GW_HWNDPREV) else { break };
            above = other;
            let mut r = RECT::default();
            if !IsWindowVisible(other).as_bool() || GetWindowRect(other, &mut r).is_err()
                || r.left >= lyrics.right || r.right <= lyrics.left
                || r.top >= lyrics.bottom || r.bottom <= lyrics.top
            {
                continue;
            }
            let mut class = [0u16; 64];
            let n = GetClassNameW(other, &mut class) as usize;
            if matches!(String::from_utf16_lossy(&class[..n]).as_str(),
                "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
            {
                let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS);
                break;
            }
        }
    }
}

fn dlyrics_op_lock() -> &'static tauri::async_runtime::Mutex<()> {
    DLYRICS_OP_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

// v2 记忆数据单独扣除 40 个逻辑像素，继续兼容已有窗口位置和尺寸。
const CTRL_STRIP: f64 = 40.0;
const MIN_WIDTH: f64 = 224.0;
const MIN_HEIGHT: f64 = 64.0;

fn capture_dlyrics_geom(app: &AppHandle) -> Option<String> {
    let w = app.get_webview_window("desktop-lyrics")?;
    if !w.is_visible().ok()? || w.is_minimized().ok()? {
        return None;
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let (pos, size) = (w.outer_position().ok()?, w.inner_size().ok()?);
    if !crate::window_geom::is_rect_visible_on_monitors(
        app,
        pos.x,
        pos.y,
        size.width,
        size.height,
        80,
        48,
    ) {
        return None;
    }
    Some(format!(
        "v2,{},{},{},{}",
        pos.x,
        pos.y,
        size.width as f64 / scale,
        (size.height as f64 / scale).max(MIN_HEIGHT) - CTRL_STRIP
    ))
}

pub(crate) fn persist_dlyrics_geom(app: &AppHandle) {
    if let Some(geom) = capture_dlyrics_geom(app) {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let _ = db::set_setting(&conn, "dlyrics_geom", &geom);
    }
}

pub(crate) fn persist_dlyrics_geom_async(app: &AppHandle) {
    if let Some(geom) = capture_dlyrics_geom(app) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            let _ = db::set_setting(&conn, "dlyrics_geom", &geom);
        });
    }
}

pub(crate) fn schedule_persist_dlyrics_geom(app: &AppHandle) {
    let mut guard = DLYRICS_GEOM_TX.lock().unwrap();
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        *guard = Some(tx);
        let app = app.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(Duration::from_millis(400));
                while rx.try_recv().is_ok() {}
                persist_dlyrics_geom(&app);
            }
        });
    }
    let _ = guard.as_ref().unwrap().send(());
}

pub(crate) async fn open(app: AppHandle) -> Result<(), String> {
    let _op = dlyrics_op_lock().lock().await;
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        if w.outer_position().is_ok() {
            let _ = w.unminimize();
            if let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) {
                if s.width >= 80
                    && s.height >= 48
                    && !crate::window_geom::is_rect_visible_on_monitors(
                        &app, p.x, p.y, s.width, s.height, 80, 48,
                    )
                {
                    let _ = w.center();
                }
            }
            w.show().map_err(|e| e.to_string())?;
            let _ = w.emit("dlyrics://state", get_state(&app.state::<AppState>()));
            let want_top = {
                let st = app.state::<AppState>();
                let conn = st.db.lock();
                db::get_setting(&conn, "dlyrics_always_top")
            };
            let _ = w.set_always_on_top(want_top.as_deref() != Some("0"));
            let _ = w.set_ignore_cursor_events(false);
            let _ = app.emit("dlyrics://opened", json!({ "locked": false }));
            let _ = app.emit("dlyrics://lock", json!({ "locked": false }));
            app.state::<AppState>()
                .dlyrics_locked
                .store(false, Ordering::SeqCst);
            let app2 = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                crate::tray::update_dlyrics_tray(&app2);
            });
            return Ok(());
        }
        eprintln!("[dlyrics] 检测到僵尸窗口，销毁后重建");
        let _ = w.destroy();
        let _ = tauri::async_runtime::spawn_blocking(|| {
            std::thread::sleep(Duration::from_millis(200));
        })
        .await;
    }

    let url = {
        let dev = cfg!(debug_assertions);
        let vm_transparent = cfg!(target_os = "linux")
            && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some();
        let suffix = if vm_transparent { "?transparent=1" } else { "" };
        if dev {
            format!("http://localhost:1420/desktop-lyrics.html{suffix}")
        } else {
            format!("desktop-lyrics.html{suffix}")
        }
    };
    let (w, h) = (800.0f64, 112.0 - CTRL_STRIP);
    let default_pos = || {
        app.primary_monitor()
            .ok()
            .flatten()
            .map(|m| {
                let s = m.size();
                let sc = m.scale_factor();
                let (sw, sh) = (s.width as f64 / sc, s.height as f64 / sc);
                ((sw - w) / 2.0, sh * 0.82 - h / 2.0)
            })
            .unwrap_or((120.0, 640.0))
    };

    let primary_sf = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .filter(|sf| sf.is_finite() && *sf > 0.0)
        .unwrap_or(1.0);
    let saved = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        db::get_setting(&conn, "dlyrics_geom")
    };
    let parsed = saved.and_then(|s| {
        let (is_v2, rest) = match s.strip_prefix("v2,") {
            Some(r) => (true, r),
            None => (false, s.as_str()),
        };
        let p: Vec<f64> = rest
            .split(',')
            .map(str::parse)
            .collect::<Result<_, _>>()
            .ok()?;
        (p.len() == 4 && p.iter().all(|n| n.is_finite()))
            .then(|| (p[0], p[1], p[2].max(MIN_WIDTH), p[3].max(MIN_HEIGHT - CTRL_STRIP), is_v2))
    });
    // 在建窗前校验目标物理矩形是否落在任一在线显示器内，避免 Linux/macOS 在未 show 前读取
    // 异步/未初始化的 outer_position/outer_size 误判越界并重置为居中。
    let (builder_x, builder_y, ww, hh, physical_pos) = match parsed {
        Some((x, y, ww, hh, true)) => {
            let px = x.round() as i32;
            let py = y.round() as i32;
            let total_h = hh + CTRL_STRIP;
            let est_sf = crate::window_geom::monitor_scale_factor_for_rect(
                &app,
                px,
                py,
                (ww * primary_sf).round() as u32,
                (total_h * primary_sf).round() as u32,
            )
            .unwrap_or(primary_sf);
            let pw = (ww * est_sf).round() as u32;
            let ph = (total_h * est_sf).round() as u32;
            if crate::window_geom::is_rect_visible_on_monitors(&app, px, py, pw, ph, 80, 48) {
                (px as f64 / primary_sf, py as f64 / primary_sf, ww, hh, Some((px, py)))
            } else {
                let (dx, dy) = default_pos();
                (dx, dy - CTRL_STRIP, ww, hh, None)
            }
        }
        Some((x, y, ww, hh, false)) => {
            let ly = y - CTRL_STRIP;
            let px = (x * primary_sf).round() as i32;
            let py = (ly * primary_sf).round() as i32;
            let pw = (ww * primary_sf).round() as u32;
            let ph = ((hh + CTRL_STRIP) * primary_sf).round() as u32;
            if crate::window_geom::is_rect_visible_on_monitors(&app, px, py, pw, ph, 80, 48) {
                (x, ly, ww, hh, None)
            } else {
                let (dx, dy) = default_pos();
                (dx, dy - CTRL_STRIP, ww, hh, None)
            }
        }
        None => {
            let (dx, dy) = default_pos();
            (dx, dy - CTRL_STRIP, w, h, None)
        }
    };
    let want_top = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        db::get_setting(&conn, "dlyrics_always_top")
    }
    .as_deref()
        != Some("0");

    let mut builder =
        WebviewWindowBuilder::new(&app, "desktop-lyrics", WebviewUrl::App(url.into()))
            .title(crate::i18n::pick("桌面歌词", "Desktop Lyrics"))
            .inner_size(ww, hh + CTRL_STRIP)
            .visible(false)
            .position(builder_x, builder_y)
            .decorations(false)
            .always_on_top(want_top)
            .skip_taskbar(true)
            .resizable(true)
            .maximizable(false)
            .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
            .focused(false)
            .shadow(false);

    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some() {
        builder = builder
            .transparent(true)
            .background_color(tauri::utils::config::Color(0, 0, 0, 0));
    }
    #[cfg(windows)]
    {
        builder = builder
            .transparent(true)
            .background_color(tauri::utils::config::Color(0, 0, 0, 0))
            .additional_browser_args(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --memory-usage-target-level=low",
            );
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.transparent(true);
    }

    let win = builder.build().map_err(|e| {
        crate::i18n::pick(
            format!("创建桌面歌词窗口失败: {e}"),
            format!("Failed to create desktop lyrics window: {e}"),
        )
    })?;

    if let Some((px, py)) = physical_pos {
        let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
        let _ = win.set_size(tauri::LogicalSize::new(ww, hh + CTRL_STRIP));
    }
    win.show().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        };
        let corner = DWMWCP_DONOTROUND;
        let _ = unsafe {
            DwmSetWindowAttribute(
                HWND(hwnd.0 as *mut _),
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&corner) as u32,
            )
        };
        let none = DWMWA_COLOR_NONE;
        let _ = unsafe {
            DwmSetWindowAttribute(
                HWND(hwnd.0 as *mut _),
                DWMWA_BORDER_COLOR,
                &none as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&none) as u32,
            )
        };
    }

    app.state::<AppState>()
        .dlyrics_locked
        .store(false, Ordering::SeqCst);
    let _ = app.emit("dlyrics://opened", json!({ "locked": false }));
    crate::tray::update_dlyrics_tray(&app);
    Ok(())
}

pub(crate) async fn close(app: AppHandle) -> Result<(), String> {
    let _op = dlyrics_op_lock().lock().await;
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        persist_dlyrics_geom(&app);
        w.hide().map_err(|e| e.to_string())?;
    }
    app.state::<AppState>()
        .dlyrics_locked
        .store(false, Ordering::SeqCst);
    let _ = app.emit("dlyrics://closed", json!({}));
    crate::tray::update_dlyrics_tray(&app);
    crate::webview_suspend::trim_if_main_hidden(&app);
    Ok(())
}

pub(crate) async fn unlock(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        let _ = w.set_ignore_cursor_events(false);
    }
    app.state::<AppState>()
        .dlyrics_locked
        .store(false, Ordering::SeqCst);
    crate::tray::update_dlyrics_tray(&app);
    Ok(())
}

pub(crate) fn is_open(app: &AppHandle) -> bool {
    app.get_webview_window("desktop-lyrics")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

pub(crate) fn set_state(app: &AppHandle, state: &AppState, payload: serde_json::Value) {
    let merged = {
        let mut guard = state.dlyrics_state.lock();
        if let (Some(dst), Some(src)) = (guard.as_object_mut(), payload.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        } else {
            *guard = payload;
        }
        guard.clone()
    };
    if app.get_webview_window("desktop-lyrics").is_some() {
        let _ = app.emit_to("desktop-lyrics", "dlyrics://state", merged);
    }
}

pub(crate) fn get_state(state: &AppState) -> serde_json::Value {
    let mut out = state.dlyrics_state.lock().clone();
    let obj = out.as_object_mut();
    let eng = &state.engine;
    let snap = eng.snapshot();
    if let Some(m) = obj {
        if let Some(s) = snap {
            m.insert("pos".into(), json!(s.pos));
            m.insert("dur".into(), json!(eng.dur_ms.load(Ordering::Relaxed)));
            m.insert("playing".into(), json!(s.state.playing));
            m.insert("speed".into(), json!(eng.speed()));
            if m.get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .is_empty()
            {
                m.insert("title".into(), json!(s.state.info.title));
                m.insert("artist".into(), json!(s.state.info.artist));
            }
        } else {
            m.insert("pos".into(), json!(0));
            m.insert("dur".into(), json!(0));
            m.insert("playing".into(), json!(false));
            m.insert("speed".into(), json!(eng.speed()));
        }
    }
    out
}

// ---------- 菜单栏歌词（Linux / GNOME 顶栏） ----------

#[cfg(target_os = "linux")]
fn menubar_file() -> Result<std::path::PathBuf, String> {
    if let Some(rt) = std::env::var_os("XDG_RUNTIME_DIR") {
        return Ok(std::path::PathBuf::from(rt).join("rustmusic-menubar.json"));
    }
    let home = std::env::var_os("HOME").ok_or_else(|| {
        crate::i18n::pick("无法定位运行时目录", "Failed to locate runtime directory")
    })?;
    Ok(std::path::PathBuf::from(home).join(".cache/rustmusic-menubar.json"))
}

#[cfg(target_os = "linux")]
pub(crate) fn menubar_write_line(line: &str, color: &str) -> Result<(), String> {
    let path = menubar_file()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| {
            crate::i18n::pick(
                format!("创建运行时目录失败: {e}"),
                format!("Failed to create runtime directory: {e}"),
            )
        })?;
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = json!({ "line": line, "ts": ts, "color": color });
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let tmp = path.with_extension(format!(
        "{}.{}.tmp",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&tmp, payload.to_string()).map_err(|e| {
        crate::i18n::pick(
            format!("写入菜单栏歌词失败: {e}"),
            format!("Failed to write menu bar lyrics: {e}"),
        )
    })?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        crate::i18n::pick(
            format!("替换菜单栏歌词失败: {e}"),
            format!("Failed to replace menu bar lyrics: {e}"),
        )
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn menubar_extension_install_blocking() -> Result<String, String> {
    const UUID: &str = "rustmusic-lyrics@lingyunstudio";
    let home = std::env::var_os("HOME")
        .ok_or_else(|| crate::i18n::pick("无法定位主目录", "Failed to locate home directory"))?;
    let dir = std::path::PathBuf::from(home)
        .join(".local/share/gnome-shell/extensions")
        .join(UUID);
    std::fs::create_dir_all(&dir).map_err(|e| {
        crate::i18n::pick(
            format!("创建扩展目录失败: {e}"),
            format!("Failed to create extension directory: {e}"),
        )
    })?;
    std::fs::write(
        dir.join("metadata.json"),
        include_str!("../extensions/menubar-lyrics/metadata.json"),
    )
    .map_err(|e| {
        crate::i18n::pick(
            format!("写入扩展元数据失败: {e}"),
            format!("Failed to write extension metadata: {e}"),
        )
    })?;
    std::fs::write(
        dir.join("extension.js"),
        include_str!("../extensions/menubar-lyrics/extension.js"),
    )
    .map_err(|e| {
        crate::i18n::pick(
            format!("写入扩展脚本失败: {e}"),
            format!("Failed to write extension script: {e}"),
        )
    })?;

    let get_out = std::process::Command::new("gsettings")
        .args(["get", "org.gnome.shell", "enabled-extensions"])
        .output()
        .map_err(|e| {
            crate::i18n::pick(
                format!("读取 GNOME 扩展配置失败（需要 gsettings）: {e}"),
                format!("Failed to read GNOME extension settings (requires gsettings): {e}"),
            )
        })?;
    let cur = String::from_utf8_lossy(&get_out.stdout).trim().to_string();
    if cur.contains(UUID) {
        return Ok(crate::i18n::pick(
            "扩展已安装并启用，顶栏未显示时请注销并重新登录一次",
            "Extension is installed and enabled. Log out and back in if it is not visible in the top bar.",
        )
        .into());
    }
    let new_val = if cur.is_empty() || cur == "@as []" || cur == "[]" {
        format!("@as ['{UUID}']")
    } else if let Some(stripped) = cur.strip_suffix(']') {
        format!("{stripped}, '{UUID}']")
    } else {
        return Err(crate::i18n::pick(
            format!("GNOME 扩展配置格式异常: {cur}"),
            format!("Unexpected GNOME extension config format: {cur}"),
        ));
    };
    let set_out = std::process::Command::new("gsettings")
        .args(["set", "org.gnome.shell", "enabled-extensions", &new_val])
        .output()
        .map_err(|e| {
            crate::i18n::pick(
                format!("写入 GNOME 扩展配置失败: {e}"),
                format!("Failed to write GNOME extension settings: {e}"),
            )
        })?;
    if !set_out.status.success() {
        let stderr = String::from_utf8_lossy(&set_out.stderr).trim().to_string();
        return Err(crate::i18n::pick(
            format!("写入 GNOME 扩展配置失败: {stderr}"),
            format!("Failed to write GNOME extension settings: {stderr}"),
        ));
    }
    Ok(crate::i18n::pick(
        "已安装并启用。注销并重新登录一次后，顶栏会出现歌词（GNOME 加载新扩展需要重启 Shell）",
        "Installed and enabled. Log out and back in to show lyrics in the top bar (GNOME Shell restart required).",
    )
    .into())
}
