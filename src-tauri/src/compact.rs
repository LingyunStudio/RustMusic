//! One lazily created flyout for the mini player and both lyric surfaces.
//! Keep all positioning in physical pixels, including negative monitor origins.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

static QUEUE: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static OPEN: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

pub fn is_visible(app: &AppHandle) -> bool {
    app.get_webview_window("compact")
        .is_some_and(|w| w.is_visible().unwrap_or(false))
}

fn anchor(
    (x, y): (i32, i32),
    (left, top, right, bottom): (i32, i32, i32, i32),
    (w, h): (i32, i32),
    gap: i32,
) -> (i32, i32) {
    let above = y - gap - h;
    let below = y + gap;
    let target = if above >= top || (below + h > bottom && y - top > bottom - y) {
        above
    } else {
        below
    };
    (
        (x - w / 2).clamp(left, (right - w).max(left)),
        target.clamp(top, (bottom - h).max(top)),
    )
}

pub fn show(app: AppHandle, queue: bool) {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    // WebView2 creation must run outside the caller's window procedure.
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = OPEN.lock();
        if let Err(e) = open(&app, queue) {
            eprintln!("[compact] {e}");
            let _ = app.emit_to("main", "compact://error", e.to_string());
        }
    });
}

fn open(app: &AppHandle, queue: bool) -> tauri::Result<()> {
    let cursor = app.cursor_position().unwrap_or_default();
    let Some(monitor) = app
        .monitor_from_point(cursor.x, cursor.y)?
        .or(app.primary_monitor()?)
    else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let (w, h) = if queue {
        (px(344.), px(432.))
    } else {
        (px(276.), px(100.))
    };
    let (w, h) = (
        w.min(area.size.width as i32),
        h.min(area.size.height as i32),
    );
    let (left, top) = (area.position.x, area.position.y);
    let (x, y) = anchor(
        (cursor.x.round() as i32, cursor.y.round() as i32),
        (
            left,
            top,
            left + area.size.width as i32,
            top + area.size.height as i32,
        ),
        (w, h),
        px(14.),
    );
    QUEUE.store(queue, Ordering::Release);
    let existing = app.get_webview_window("compact");
    let reuse = existing.is_some();
    let window = if let Some(existing) = existing {
        existing
    } else {
        let builder =
            WebviewWindowBuilder::new(app, "compact", WebviewUrl::App("compact.html".into()))
                .title("RustMusic")
                .visible(false)
                .focused(false)
                .decorations(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .inner_size(w as f64 / scale, h as f64 / scale);
        #[cfg(windows)]
        let builder = builder.additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --memory-usage-target-level=low",
        );
        let win = builder.build()?;
        #[cfg(windows)]
        crate::webview_suspend::configure_small_webview(&win);
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::Graphics::Dwm::{
                DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            };
            let corner = DWMWCP_ROUND;
            let _ = unsafe {
                DwmSetWindowAttribute(
                    HWND(hwnd.0 as *mut _),
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &corner as *const _ as *const std::ffi::c_void,
                    std::mem::size_of_val(&corner) as u32,
                )
            };
        }
        win
    };
    window.set_position(PhysicalPosition::new(x, y))?;
    window.set_size(PhysicalSize::new(w as u32, h as u32))?;
    window.show()?;
    window.set_focus()?;
    if reuse {
        notify(app);
    }
    Ok(())
}

// 首次加载时 JS 可能在 show() 之前就绪。与创建串行，避免错过首次同步。
pub fn ready(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = OPEN.lock();
        if is_visible(&app) {
            notify(&app);
        }
    });
}

fn notify(app: &AppHandle) {
    let _ = app.emit_to("compact", "compact://show", QUEUE.load(Ordering::Acquire));
}

pub fn dismiss(app: &AppHandle) {
    let Some(window) = app.get_webview_window("compact") else {
        return;
    };
    if !window.is_visible().unwrap_or(false) || window.hide().is_err() {
        return;
    }
    // 主窗可能还在从挂起恢复，丢弃尚未交给 JS 的订阅请求，保留已点的播放操作。
    if let Some(st) = app.try_state::<crate::AppState>() {
        st.pending_wake_events.lock().retain(|(event, payload)| {
            event != "media://control" || payload["action"] != "compact_sync"
        });
    }
    let _ = app.emit("compact://closed", ());
    if !app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false))
    {
        crate::webview_suspend::schedule_resuspend(app);
    }

    // 短时间内重开或在音量与队列之间切换时复用，否则释放整个渲染器。
    // destroy 异步投递，等 Tauri 移除旧标签再允许 open 复用同名窗口。
    let gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let guard = OPEN.lock();
        if GENERATION.load(Ordering::SeqCst) != gen || window.is_visible().unwrap_or(true) {
            return;
        }
        if window.destroy().is_ok() {
            for _ in 0..50 {
                if app.get_webview_window("compact").is_none() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        drop(guard);
        #[cfg(windows)]
        crate::webview_suspend::trim_small_mode(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn anchors_to_pointer_and_respects_monitor_work_area() {
        assert_eq!(
            anchor((-10, 1060), (-1920, 0, 0, 1040), (340, 400), 22),
            (-340, 638)
        );
        assert_eq!(anchor((11, 24), (0, 0, 1920, 1040), (260, 96), 22), (0, 46));
        assert_eq!(
            anchor((800, -42), (0, -1080, 1920, -48), (360, 400), 22),
            (620, -464)
        );
    }
}
