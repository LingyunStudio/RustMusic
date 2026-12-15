//! 统一的媒体控制转发中心（托盘 / SMTC / 桌面歌词 → 引擎 / 桌面歌词 / 前端）。
//! 脱离 `tray` 模块，消除 `smtc -> tray` 和 `commands -> tray` 的越权依赖。

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::webview_suspend::{resume_main_webview, schedule_resuspend, show_main};
use crate::AppState;

/// 统一的媒体控制转发：
/// 主窗口挂起时：
/// - `play` / `pause` / `toggle` / `stop` 且引擎已有当前曲目 → 直接在 Rust 引擎执行，零唤醒主 WebView；
/// - `dlyrics_toggle` → 直接在 Rust 侧开关/解锁桌面歌词，零唤醒主 WebView；
/// - `prev` / `next` 等依赖前端队列编排的操作 → 短暂唤醒主 WebView 转发，8s 后自动重新挂起。
pub(crate) fn dispatch(app: &AppHandle, action: &str, value: Option<f64>) {
    if action == "show" {
        show_main(app);
        return;
    }
    let suspended = app
        .state::<AppState>()
        .webview_suspended
        .load(Ordering::SeqCst);

    if suspended {
        if action == "dlyrics_toggle" {
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                let is_open = crate::desktop_lyrics::is_open(&app2);
                let is_locked = app2
                    .state::<AppState>()
                    .dlyrics_locked
                    .load(Ordering::SeqCst);
                if !is_open {
                    let _ = crate::desktop_lyrics::open(app2).await;
                } else if is_locked {
                    let _ = crate::desktop_lyrics::unlock(app2.clone()).await;
                    let _ = app2.emit("dlyrics://lock", serde_json::json!({ "locked": false }));
                } else {
                    let _ = crate::desktop_lyrics::close(app2).await;
                }
            });
            return;
        }
        let eng = app.state::<AppState>().engine.clone();
        if eng.current.read().is_some()
            && matches!(action, "toggle" | "play" | "pause" | "stop")
        {
            let act = action.to_string();
            let app2 = app.clone();
            std::thread::spawn(move || {
                match act.as_str() {
                    "toggle" => eng.toggle(),
                    "play" => eng.resume(),
                    "pause" => eng.pause(),
                    "stop" => eng.stop(),
                    _ => {}
                }
                if app2.get_webview_window("desktop-lyrics").is_some() {
                    let playing = !eng.user_paused.load(Ordering::Relaxed) && eng.is_active();
                    let _ = app2.emit_to(
                        "desktop-lyrics",
                        "dlyrics://pos",
                        serde_json::json!({
                            "pos": eng.played_pos_ms(),
                            "dur": eng.dur_ms.load(Ordering::Relaxed),
                            "playing": playing,
                            "speed": eng.speed(),
                        }),
                    );
                }
            });
            return;
        }
    }

    if !suspended {
        let _ = app.emit_to(
            "main",
            "media://control",
            serde_json::json!({ "action": action, "value": value }),
        );
        let hidden = app
            .get_webview_window("main")
            .map(|w| !w.is_visible().unwrap_or(true))
            .unwrap_or(false);
        if hidden {
            schedule_resuspend(app);
        }
        return;
    }
    resume_main_webview(app, true);
    let app2 = app.clone();
    let action = action.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        let _ = app2.emit_to(
            "main",
            "media://control",
            serde_json::json!({ "action": action, "value": value }),
        );
        schedule_resuspend(&app2);
    });
}
