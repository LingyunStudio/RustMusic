//! 主窗口与迷你小窗几何持久化（脱离命令层，供 `main.rs`、`tray.rs` 与 `commands::window` 共用）。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

use crate::db;
use crate::AppState;

const MINI_DEFAULT_W: f64 = 360.0;
const MINI_DEFAULT_H: f64 = 118.0;
const MINI_MIN_W: f64 = 300.0;
const MINI_MIN_H: f64 = 70.0;
const MINI_MAX_W: f64 = 1600.0;
const MINI_MAX_H: f64 = 1200.0;

static MAIN_GEOM_TX: Mutex<Option<Sender<()>>> = Mutex::new(None);
/// 当前主窗口是否处于迷你小窗模式：用于在 Move/Resize/Close/Quit 时分流写入
/// `mini_prev_size` / `mini_prev_pos` 还是 `main_win_geom`，防止互污染。
static MINI_MODE: AtomicBool = AtomicBool::new(false);
/// 程序主动切换模式（进入/退出迷你模式）期间的防抖抑制截止时间戳（UTC 毫秒），
/// 防止切换动画/异步 WM_SIZE 过渡尺寸误覆盖记忆。
static TRANSITION_SUPPRESS_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mark_geom_transition(ms: u64) {
    TRANSITION_SUPPRESS_UNTIL_MS.store(now_ms().saturating_add(ms), Ordering::SeqCst);
}

fn in_geom_transition() -> bool {
    now_ms() < TRANSITION_SUPPRESS_UNTIL_MS.load(Ordering::SeqCst)
}

fn clamp_mini_size(lw: f64, lh: f64) -> Option<(f64, f64)> {
    if !lw.is_finite() || !lh.is_finite() || lw < 200.0 || lh < 50.0 {
        return None;
    }
    Some((
        lw.round().clamp(MINI_MIN_W, MINI_MAX_W),
        lh.round().clamp(MINI_MIN_H, MINI_MAX_H),
    ))
}

fn parse_mini_size(raw: &str) -> Option<(f64, f64)> {
    let p: Vec<f64> = raw.split(',').filter_map(|v| v.trim().parse().ok()).collect();
    if p.len() != 2 {
        return None;
    }
    clamp_mini_size(p[0], p[1])
}

fn parse_mini_pos(raw: &str) -> Option<(i32, i32)> {
    let p: Vec<i32> = raw.split(',').filter_map(|v| v.trim().parse().ok()).collect();
    if p.len() != 2 {
        return None;
    }
    Some((p[0], p[1]))
}

fn is_rect_visible_on_monitors(
    app: &AppHandle,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    min_ov_w: i64,
    min_ov_h: i64,
) -> bool {
    app.available_monitors()
        .ok()
        .map(|mons| {
            if mons.is_empty() {
                return true;
            }
            let wx1 = x as i64;
            let wy1 = y as i64;
            let wx2 = wx1 + width as i64;
            let wy2 = wy1 + height as i64;
            mons.iter().any(|m| {
                let mp = m.position();
                let ms = m.size();
                let mx1 = mp.x as i64;
                let my1 = mp.y as i64;
                let mx2 = mx1 + ms.width as i64;
                let my2 = my1 + ms.height as i64;
                let ov_w = (wx2.min(mx2) - wx1.max(mx1)).max(0);
                let ov_h = (wy2.min(my2) - wy1.max(my1)).max(0);
                ov_w >= min_ov_w && ov_h >= min_ov_h
            })
        })
        .unwrap_or(false)
}

/// 采集主窗口当前几何（物理像素 `(x, y, w, h, is_max)`）。
/// 最小化、全屏或迷你小窗模式时返回 `None`，避免污染主窗口记忆。
fn capture_main_geom(app: &AppHandle) -> Option<(i32, i32, u32, u32, bool)> {
    if MINI_MODE.load(Ordering::SeqCst) {
        return None;
    }
    let w = app.get_webview_window("main")?;
    if !w.is_visible().unwrap_or(false)
        || w.is_minimized().unwrap_or(false)
        || w.is_fullscreen().unwrap_or(false)
    {
        return None;
    }
    let is_max = w.is_maximized().unwrap_or(false);
    let sf = w.scale_factor().unwrap_or(1.0);
    let size = w.outer_size().ok()?;
    let pos = w.outer_position().ok()?;
    let lw = size.width as f64 / sf;
    let lh = size.height as f64 / sf;
    if !is_max && (lw < 760.0 || lh < 520.0) {
        return None;
    }
    Some((pos.x, pos.y, size.width, size.height, is_max))
}

/// 采集迷你窗口当前几何（逻辑宽高 + 物理位置）。
/// 仅在 `MINI_MODE == true` 且窗口可见、未最小化、未最大化/全屏时返回有效值。
fn capture_mini_geom(app: &AppHandle) -> Option<(f64, f64, Option<(i32, i32)>)> {
    if !MINI_MODE.load(Ordering::SeqCst) {
        return None;
    }
    let w = app.get_webview_window("main")?;
    if !w.is_visible().unwrap_or(false)
        || w.is_minimized().unwrap_or(false)
        || w.is_maximized().unwrap_or(false)
        || w.is_fullscreen().unwrap_or(false)
    {
        return None;
    }
    let size = w.inner_size().ok()?;
    let sf = w.scale_factor().ok()?;
    if sf <= 0.0 {
        return None;
    }
    let (lw, lh) = clamp_mini_size(size.width as f64 / sf, size.height as f64 / sf)?;
    let pos = w.outer_position().ok().map(|p| (p.x, p.y));
    Some((lw, lh, pos))
}

fn save_main_geom_to_db(app: &AppHandle, captured: (i32, i32, u32, u32, bool)) {
    let (x, y, width, height, is_max) = captured;
    let st = app.state::<AppState>();
    let conn = st.db.lock();
    let val = if is_max {
        if let Some(prev) = db::get_setting(&conn, "main_win_geom") {
            let p: Vec<i64> = prev.split(',').filter_map(|v| v.parse().ok()).collect();
            if p.len() == 5 && p[2] >= 600 && p[3] >= 400 {
                format!("{},{},{},{},1", p[0], p[1], p[2], p[3])
            } else {
                format!("{x},{y},{width},{height},1")
            }
        } else {
            format!("{x},{y},{width},{height},1")
        }
    } else {
        format!("{x},{y},{width},{height},0")
    };
    db::set_setting(&conn, "main_win_geom", &val);
}

fn save_mini_geom_to_db(app: &AppHandle, captured: (f64, f64, Option<(i32, i32)>)) {
    let (lw, lh, pos) = captured;
    let st = app.state::<AppState>();
    let conn = st.db.lock();
    db::set_setting(&conn, "mini_prev_size", &format!("{lw},{lh}"));
    if let Some((x, y)) = pos {
        db::set_setting(&conn, "mini_prev_pos", &format!("{x},{y}"));
    }
}

/// 在 UI 事件循环线程安全保存当前窗口几何（主窗或迷你窗）：
/// 主线程仅读取几何，SQLite 写丢到后台阻塞池。
pub(crate) fn persist_main_geom_async(app: &AppHandle) {
    if MINI_MODE.load(Ordering::SeqCst) {
        if let Some(cap) = capture_mini_geom(app) {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                save_mini_geom_to_db(&app, cap);
            });
        }
    } else if let Some(cap) = capture_main_geom(app) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            save_main_geom_to_db(&app, cap);
        });
    }
}

/// 进程退出前同步落盘当前窗口几何（供托盘“退出”菜单在 `app.exit(0)` 前调用）。
pub(crate) fn persist_current_geom_sync(app: &AppHandle) {
    if MINI_MODE.load(Ordering::SeqCst) {
        if let Some(cap) = capture_mini_geom(app) {
            save_mini_geom_to_db(app, cap);
        }
    } else if let Some(cap) = capture_main_geom(app) {
        save_main_geom_to_db(app, cap);
    }
}

/// 主窗口/迷你窗口移动与缩放防抖落盘（静止 350ms 后写库，不拖慢拖拽帧率）。
pub(crate) fn schedule_persist_main_geom(app: &AppHandle) {
    if in_geom_transition() {
        return;
    }
    let mut guard = MAIN_GEOM_TX.lock().unwrap();
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        *guard = Some(tx);
        let app = app.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(Duration::from_millis(350));
                while rx.try_recv().is_ok() {}
                if in_geom_transition() {
                    continue;
                }
                if MINI_MODE.load(Ordering::SeqCst) {
                    if let Some(cap) = capture_mini_geom(&app) {
                        save_mini_geom_to_db(&app, cap);
                    }
                } else if let Some(cap) = capture_main_geom(&app) {
                    save_main_geom_to_db(&app, cap);
                }
            }
        });
    }
    let _ = guard.as_ref().unwrap().send(());
}

/// 启动时恢复主窗口位置与尺寸（校验目标区域至少与一块在线显示器相交，防止拔掉副屏后窗口跑出屏幕外）。
pub(crate) fn restore_main_geom(app: &AppHandle, conn: &rusqlite::Connection) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    let Some(raw) = db::get_setting(conn, "main_win_geom") else {
        return;
    };
    let p: Vec<i64> = raw.split(',').filter_map(|v| v.parse().ok()).collect();
    if p.len() != 5 {
        return;
    }
    let (x, y, width, height, is_max) = (
        p[0] as i32,
        p[1] as i32,
        p[2] as u32,
        p[3] as u32,
        p[4] != 0,
    );
    if width < 600 || height < 400 {
        return;
    }
    if !is_rect_visible_on_monitors(app, x, y, width, height, 120, 80) {
        return;
    }
    let sf = w.scale_factor().unwrap_or(1.0);
    let min_w = (880.0 * sf).round() as u32;
    let min_h = (600.0 * sf).round() as u32;
    let _ = w.set_size(tauri::PhysicalSize::new(width.max(min_w), height.max(min_h)));
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    if is_max {
        let _ = w.maximize();
    }
}

/// 在主 UI 线程顺序执行窗口几何调整并等待完成，避免跨线程调用与 Win32 `WM_SIZE` / `WM_GETMINMAXINFO` 竞态。
fn run_on_ui_sync<F>(app: &AppHandle, f: F)
where
    F: FnOnce() + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
    if app
        .run_on_main_thread(move || {
            f();
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.recv_timeout(Duration::from_secs(2));
    }
}

/// 进入迷你小窗模式：记录原主窗口尺寸位置，窗口缩为记忆中的迷你尺寸（与位置）。
pub(crate) fn enter_mini_mode(app: &AppHandle) {
    // 若已在迷你模式（例如前端页面热重载再次触发），先保存当前迷你窗尺寸，避免回退旧值或覆盖主窗几何
    let was_mini = MINI_MODE.load(Ordering::SeqCst);
    if was_mini {
        if let Some(cap) = capture_mini_geom(app) {
            save_mini_geom_to_db(app, cap);
        }
    }

    let (mini_w, mini_h, mini_pos) = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let (w, h) = db::get_setting(&conn, "mini_prev_size")
            .and_then(|s| parse_mini_size(&s))
            .unwrap_or((MINI_DEFAULT_W, MINI_DEFAULT_H));
        let pos = db::get_setting(&conn, "mini_prev_pos").and_then(|s| parse_mini_pos(&s));
        (w, h, pos)
    };

    mark_geom_transition(700);
    MINI_MODE.store(true, Ordering::SeqCst);

    let app_ui = app.clone();
    let captured_main: std::sync::Arc<Mutex<Option<(i32, i32, u32, u32, bool)>>> =
        std::sync::Arc::new(Mutex::new(None));
    let captured_out = captured_main.clone();

    run_on_ui_sync(app, move || {
        if let Some(w) = app_ui.get_webview_window("main") {
            let is_max = w.is_maximized().unwrap_or(false);
            if !was_mini {
                if let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) {
                    let sf = w.scale_factor().unwrap_or(1.0);
                    let lw = size.width as f64 / sf;
                    let lh = size.height as f64 / sf;
                    if is_max || (lw >= 760.0 && lh >= 520.0) {
                        *captured_out.lock().unwrap() =
                            Some((pos.x, pos.y, size.width, size.height, is_max));
                    }
                }
            }
            if is_max {
                let _ = w.unmaximize();
            }
            let _ = w.set_min_size(Some(tauri::LogicalSize::new(MINI_MIN_W, MINI_MIN_H)));
            // 多屏混合 DPI 时先移至目标屏幕再设逻辑尺寸，避免跨屏 DPI 缩放偏差
            if let Some((mx, my)) = mini_pos {
                let sf = w.scale_factor().unwrap_or(1.0);
                let pw = (mini_w * sf).round() as u32;
                let ph = (mini_h * sf).round() as u32;
                if is_rect_visible_on_monitors(&app_ui, mx, my, pw, ph, 80, 40) {
                    let _ = w.set_position(tauri::PhysicalPosition::new(mx, my));
                }
            }
            let _ = w.set_size(tauri::LogicalSize::new(mini_w, mini_h));
            let _ = w.set_always_on_top(true);
        }
    });

    if let Some((x, y, width, height, is_max)) = captured_main.lock().unwrap().take() {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let geom = if is_max {
            if let Some(prev) = db::get_setting(&conn, "main_win_geom") {
                let p: Vec<i64> = prev.split(',').filter_map(|v| v.parse().ok()).collect();
                if p.len() == 5 && p[2] >= 600 && p[3] >= 400 {
                    format!("{},{},{},{},1", p[0], p[1], p[2], p[3])
                } else {
                    format!("{x},{y},{width},{height},1")
                }
            } else {
                format!("{x},{y},{width},{height},1")
            }
        } else {
            format!("{x},{y},{width},{height},0")
        };
        db::set_setting(&conn, "main_prev_geom", &geom);
    }
    mark_geom_transition(250);
}

/// 退出迷你小窗模式：保存迷你窗自定义尺寸与位置，还原为主窗口并恢复原尺寸位置。
pub(crate) fn exit_mini_mode(app: &AppHandle) {
    let saved = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        db::get_setting(&conn, "main_prev_geom")
    };

    mark_geom_transition(700);
    let captured_mini: std::sync::Arc<Mutex<Option<(f64, f64, Option<(i32, i32)>)>>> =
        std::sync::Arc::new(Mutex::new(None));
    let captured_mini_out = captured_mini.clone();

    let app_ui = app.clone();
    run_on_ui_sync(app, move || {
        // 先在主 UI 线程读取最新迷你窗尺寸与位置，避免跨线程读到滞后几何
        if let Some(cap) = capture_mini_geom(&app_ui) {
            *captured_mini_out.lock().unwrap() = Some(cap);
        }
        MINI_MODE.store(false, Ordering::SeqCst);
        if let Some(w) = app_ui.get_webview_window("main") {
            let _ = w.set_always_on_top(false);
            let mut restored = false;
            if let Some(s) = saved {
                let p: Vec<f64> = s.split(',').filter_map(|v| v.parse().ok()).collect();
                if p.len() == 5 {
                    let (x, y, width, height, is_max) = (p[0], p[1], p[2], p[3], p[4] > 0.5);
                    if width >= 600.0 && height >= 400.0 {
                        let sf = w.scale_factor().unwrap_or(1.0);
                        let min_w = (880.0 * sf).round();
                        let min_h = (600.0 * sf).round();
                        let _ = w.set_min_size(Some(tauri::LogicalSize::new(880.0, 600.0)));
                        let _ = w.set_size(tauri::PhysicalSize::new(
                            width.max(min_w) as u32,
                            height.max(min_h) as u32,
                        ));
                        let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
                        if is_max {
                            let _ = w.maximize();
                        }
                        restored = true;
                    }
                }
            }
            if !restored {
                let _ = w.set_min_size(Some(tauri::LogicalSize::new(880.0, 600.0)));
                let _ = w.set_size(tauri::LogicalSize::new(1280.0, 880.0));
                let _ = w.center();
            }
        }
    });
    if let Some(cap) = captured_mini.lock().unwrap().take() {
        save_mini_geom_to_db(app, cap);
    }
    mark_geom_transition(250);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mini_size_clamps_dpi_rounding_and_large_cards() {
        // 125%/150% DPI 下缩到最小时可能因取整得到 299x69，应夹回最小尺寸而非静默丢弃
        assert_eq!(clamp_mini_size(299.4, 69.2), Some((300.0, 70.0)));
        assert_eq!(clamp_mini_size(480.2, 320.8), Some((480.0, 321.0)));
        assert_eq!(clamp_mini_size(1400.0, 1050.0), Some((1400.0, 1050.0)));
        assert_eq!(clamp_mini_size(1800.0, 1300.0), Some((1600.0, 1200.0)));
        // 异常极小值（如最小化 0x0）必须忽略
        assert_eq!(clamp_mini_size(0.0, 0.0), None);
        assert_eq!(clamp_mini_size(120.0, 40.0), None);
    }

    #[test]
    fn mini_size_and_pos_parse_roundtrip() {
        assert_eq!(parse_mini_size("520,380"), Some((520.0, 380.0)));
        assert_eq!(parse_mini_size("480.0, 260.0"), Some((480.0, 260.0)));
        assert_eq!(parse_mini_size("bad"), None);
        assert_eq!(parse_mini_pos("1280,-120"), Some((1280, -120)));
        assert_eq!(parse_mini_pos("invalid"), None);
    }
}
