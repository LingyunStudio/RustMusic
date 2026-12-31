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
#[cfg(windows)]
static DLYRICS_DRAGGING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

const CTRL_STRIP: f64 = 40.0;
const MAX_BODY_H: f64 = 220.0;

fn dlyrics_op_lock() -> &'static tauri::async_runtime::Mutex<()> {
    DLYRICS_OP_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

/// 启动桌面歌词窗口拖拽：Windows 下使用原生光标追踪 + SetWindowPos，
/// 彻底规避 HTCAPTION 靠近屏幕顶部触发 Win11 Aero Snap 纵向拉满与顶部坐标回弹限制。
pub(crate) fn start_drag(app: &AppHandle) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetSystemMetrics, GetWindowRect, IsWindow, SetWindowPos, SM_SWAPBUTTON,
            SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        };

        let Some(hwnd_raw) = app
            .get_webview_window("desktop-lyrics")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
        else {
            return;
        };
        if DLYRICS_DRAGGING.swap(true, Ordering::AcqRel) {
            return;
        }
        let app2 = app.clone();
        let _ = std::thread::Builder::new()
            .name("dlyrics-drag".into())
            .spawn(move || {
                unsafe {
                    let hwnd = HWND(hwnd_raw as *mut _);
                    let (mut origin_pt, mut origin_rc) = (POINT::default(), RECT::default());
                    if GetCursorPos(&mut origin_pt).is_ok()
                        && GetWindowRect(hwnd, &mut origin_rc).is_ok()
                    {
                        let btn = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                            VK_RBUTTON
                        } else {
                            VK_LBUTTON
                        };
                        let mut last_pt = origin_pt;
                        let mut moved = false;
                        let mut cancelled = false;
                        while IsWindow(Some(hwnd)).as_bool() && GetAsyncKeyState(btn.0 as i32) < 0 {
                            if GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0 {
                                let _ = SetWindowPos(
                                    hwnd,
                                    None,
                                    origin_rc.left,
                                    origin_rc.top,
                                    0,
                                    0,
                                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                                );
                                cancelled = true;
                                break;
                            }
                            let mut cur = POINT::default();
                            if GetCursorPos(&mut cur).is_ok() && cur != last_pt {
                                let dx = cur.x - origin_pt.x;
                                let dy = cur.y - origin_pt.y;
                                if moved || dx.abs() > 3 || dy.abs() > 3 {
                                    last_pt = cur;
                                    moved = true;
                                    let nx = origin_rc.left + dx;
                                    let ny = origin_rc.top + dy;
                                    let _ = SetWindowPos(
                                        hwnd,
                                        None,
                                        nx,
                                        ny,
                                        0,
                                        0,
                                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                                    );
                                }
                            }
                            std::thread::sleep(Duration::from_millis(4));
                        }
                        if moved && !cancelled {
                            persist_dlyrics_geom(&app2);
                        }
                    }
                }
                DLYRICS_DRAGGING.store(false, Ordering::Release);
            });
    }
    #[cfg(not(windows))]
    {
        if let Some(w) = app.get_webview_window("desktop-lyrics") {
            let _ = w.start_dragging();
        }
    }
}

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
        24,
    ) {
        return None;
    }
    Some(format!(
        "v2,{},{},{},{}",
        pos.x,
        pos.y,
        size.width as f64 / scale,
        ((size.height as f64 / scale) - CTRL_STRIP).clamp(32.0, MAX_BODY_H)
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
            let _ = w.set_max_size(Some(tauri::LogicalSize::new(
                2400.0,
                MAX_BODY_H + CTRL_STRIP,
            )));
            if let (Ok(mut p), Ok(mut s)) = (w.outer_position(), w.outer_size()) {
                let sf = w.scale_factor().unwrap_or(1.0).max(0.5);
                let max_ph = ((MAX_BODY_H + CTRL_STRIP) * sf).round() as u32;
                if s.height > max_ph + 8 {
                    let target_lh = 96.0 + CTRL_STRIP;
                    let target_ph = (target_lh * sf).round() as u32;
                    p.y += ((s.height.saturating_sub(target_ph)) / 2) as i32;
                    s.height = target_ph;
                    let _ = w.set_size(tauri::LogicalSize::new(s.width as f64 / sf, target_lh));
                    let _ = w.set_position(tauri::PhysicalPosition::new(p.x, p.y));
                }
                if s.width >= 80
                    && s.height >= 24
                    && !crate::window_geom::is_rect_visible_on_monitors(
                        &app, p.x, p.y, s.width, s.height, 80, 24,
                    )
                {
                    let _ = w.center();
                }
            }
            w.show().map_err(|e| e.to_string())?;
            let _ = app.emit_to(
                "desktop-lyrics",
                "dlyrics://state",
                get_state(&app.state::<AppState>()),
            );
            #[cfg(windows)]
            crate::webview_suspend::trim_small_mode(&app);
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
        let vm_transparent = cfg!(target_os = "linux")
            && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some();
        let suffix = if vm_transparent { "?transparent=1" } else { "" };
        // WebviewUrl::App resolves against the dev server or bundled assets.
        format!("desktop-lyrics.html{suffix}")
    };
    let (w, h) = (760.0f64, 78.0f64);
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
    let mut sanitized_oversized = false;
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
            .then(|| (p[0], p[1], p[2].max(256.0), p[3].max(32.0), is_v2))
    });
    // 在建窗前校验目标物理矩形是否落在任一在线显示器内，并自动修复曾被 Aero Snap 拉满的异常高度。
    let (builder_x, builder_y, ww, hh, physical_pos) = match parsed {
        Some((x, y, ww, raw_hh, true)) => {
            let px = x.round() as i32;
            let mut py = y.round() as i32;
            let est_sf = crate::window_geom::monitor_scale_factor_for_rect(
                &app,
                px,
                py,
                (ww * primary_sf).round() as u32,
                ((raw_hh + CTRL_STRIP) * primary_sf).round() as u32,
            )
            .unwrap_or(primary_sf);
            let hh = if raw_hh > MAX_BODY_H {
                sanitized_oversized = true;
                let clamped = if raw_hh > 320.0 { 96.0 } else { MAX_BODY_H };
                py += ((raw_hh - clamped) * 0.5 * est_sf).round() as i32;
                clamped
            } else {
                raw_hh
            };
            let total_h = hh + CTRL_STRIP;
            let pw = (ww * est_sf).round() as u32;
            let ph = (total_h * est_sf).round() as u32;
            if crate::window_geom::is_rect_visible_on_monitors(&app, px, py, pw, ph, 80, 24) {
                (
                    px as f64 / primary_sf,
                    py as f64 / primary_sf,
                    ww,
                    hh,
                    Some((px, py)),
                )
            } else {
                let (dx, dy) = default_pos();
                (dx, dy - CTRL_STRIP, ww, hh, None)
            }
        }
        Some((x, y, ww, raw_hh, false)) => {
            let (hh, y_adj) = if raw_hh > MAX_BODY_H {
                sanitized_oversized = true;
                let clamped = if raw_hh > 320.0 { 96.0 } else { MAX_BODY_H };
                (clamped, y + (raw_hh - clamped) * 0.5)
            } else {
                (raw_hh, y)
            };
            let ly = y_adj - CTRL_STRIP;
            let px = (x * primary_sf).round() as i32;
            let py = (ly * primary_sf).round() as i32;
            let pw = (ww * primary_sf).round() as u32;
            let ph = ((hh + CTRL_STRIP) * primary_sf).round() as u32;
            if crate::window_geom::is_rect_visible_on_monitors(&app, px, py, pw, ph, 80, 24) {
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
            .min_inner_size(256.0, 72.0)
            .max_inner_size(2400.0, MAX_BODY_H + CTRL_STRIP)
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

    #[cfg(windows)]
    crate::webview_suspend::configure_small_webview(&win);
    if let Some((px, py)) = physical_pos {
        let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
        let _ = win.set_size(tauri::LogicalSize::new(ww, hh + CTRL_STRIP));
    }
    win.show().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    crate::webview_suspend::trim_small_mode(&app);
    if sanitized_oversized {
        persist_dlyrics_geom_async(&app);
    }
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
    // 桌面歌词重开时会取完整快照。播放/配色等增量更新无需重复复制或发送逐字歌词。
    let update = is_open(app).then(|| payload.clone());
    {
        let mut guard = state.dlyrics_state.lock();
        #[cfg(windows)]
        crate::taskbar_lyric::ingest(&payload);
        match (guard.as_object_mut(), payload) {
            (Some(dst), serde_json::Value::Object(src)) => dst.extend(src),
            (_, payload) => *guard = payload,
        }
    }
    if let Some(update) = update {
        let _ = app.emit_to("desktop-lyrics", "dlyrics://state", update);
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
