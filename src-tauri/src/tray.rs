//! 系统托盘：菜单构建 + 统一的媒体控制转发（托盘/SMTC → 前端）。
//! WebView 挂起中：先唤醒再延迟转发，控制恢复可用；窗口仍隐藏时稍后重新挂起。
use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Listener, Manager};

use crate::webview_suspend::{
    prewarm_main_webview, resume_main_webview, schedule_resuspend, show_main,
};
use crate::AppState;

struct TrayItems {
    show: MenuItem<tauri::Wry>,
    dlyrics: MenuItem<tauri::Wry>,
    last_dlyrics_text: String,
    pp: MenuItem<tauri::Wry>,
    prev: MenuItem<tauri::Wry>,
    next: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

static TRAY_ITEMS: std::sync::Mutex<Option<TrayItems>> = std::sync::Mutex::new(None);

fn dlyrics_label(app: &AppHandle) -> &'static str {
    let is_open = app
        .get_webview_window("desktop-lyrics")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let is_locked = app
        .state::<AppState>()
        .dlyrics_locked
        .load(Ordering::SeqCst);

    if !is_open {
        crate::i18n::pick("开启桌面歌词", "Show Desktop Lyrics")
    } else if is_locked {
        crate::i18n::pick("解锁桌面歌词", "Unlock Desktop Lyrics")
    } else {
        crate::i18n::pick("关闭桌面歌词", "Hide Desktop Lyrics")
    }
}

/// 刷新系统托盘全部菜单文案（语言切换时调用）
pub(crate) fn refresh_tray_labels(app: &AppHandle) {
    let dlyrics = dlyrics_label(app);
    if let Some(items) = TRAY_ITEMS.lock().unwrap().as_mut() {
        let _ = items.show.set_text(crate::i18n::pick("显示主界面", "Show Main Window"));
        let _ = items.dlyrics.set_text(dlyrics);
        items.last_dlyrics_text = dlyrics.to_string();
        let _ = items.pp.set_text(crate::i18n::pick("播放 / 暂停", "Play / Pause"));
        let _ = items.prev.set_text(crate::i18n::pick("上一首", "Previous"));
        let _ = items.next.set_text(crate::i18n::pick("下一首", "Next"));
        let _ = items.quit.set_text(crate::i18n::pick("退出", "Quit"));
    }
}

/// 统一的媒体控制转发（托盘/SMTC/桌面歌词 → 引擎/前端）。
/// 主窗口挂起时：
/// - play / pause / toggle / stop 且引擎已有当前曲目 → 直接在 Rust 引擎执行，零唤醒主 WebView；
/// - dlyrics_toggle → 直接在 Rust 侧开关/解锁桌面歌词，零唤醒主 WebView；
/// - prev / next 等依赖前端队列编排的操作 → 短暂唤醒主 WebView 转发，8s 后自动重新挂起。
pub(crate) fn media_control(app: &AppHandle, action: &str, value: Option<f64>) {
    if action == "show" {
        show_main(app);
        return;
    }
    let suspended = app
        .state::<AppState>()
        .webview_suspended
        .load(Ordering::SeqCst);

    if suspended {
        // 挂起态桌面歌词开关/解锁直通 Rust，避免无故唤醒 100~200MB 的主渲染进程
        if action == "dlyrics_toggle" {
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                let is_open = app2
                    .get_webview_window("desktop-lyrics")
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                let is_locked = app2
                    .state::<AppState>()
                    .dlyrics_locked
                    .load(Ordering::SeqCst);
                if !is_open {
                    let _ = crate::commands::desktop_lyrics_open(app2).await;
                } else if is_locked {
                    let _ = crate::commands::desktop_lyrics_unlock(app2.clone()).await;
                    let _ = app2.emit("dlyrics://lock", serde_json::json!({ "locked": false }));
                } else {
                    let _ = crate::commands::desktop_lyrics_close(app2).await;
                }
            });
            return;
        }
        // 挂起态播放/暂停/停止直通引擎（仅当已有当前曲目时；空队列回落唤醒前端起播）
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
        // 托盘隐藏态连续按媒体键时顺延重挂起倒计时，避免刚切歌即被旧定时器冻结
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

/// 更新托盘菜单中桌面歌词控制项的文本（开启 / 关闭 / 解锁）；文案未变时跳过系统调用
pub(crate) fn update_dlyrics_tray(app: &AppHandle) {
    let text = dlyrics_label(app);
    if let Some(items) = TRAY_ITEMS.lock().unwrap().as_mut() {
        if items.last_dlyrics_text != text {
            let _ = items.dlyrics.set_text(text);
            items.last_dlyrics_text = text.to_string();
        }
    }
}

pub(crate) fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(
        app,
        "show",
        crate::i18n::pick("显示主界面", "Show Main Window"),
        true,
        None::<&str>,
    )?;
    let dlyrics = MenuItem::with_id(
        app,
        "dlyrics",
        crate::i18n::pick("开启桌面歌词", "Show Desktop Lyrics"),
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let pp = MenuItem::with_id(
        app,
        "pp",
        crate::i18n::pick("播放 / 暂停", "Play / Pause"),
        true,
        None::<&str>,
    )?;
    let prev = MenuItem::with_id(
        app,
        "prev",
        crate::i18n::pick("上一首", "Previous"),
        true,
        None::<&str>,
    )?;
    let next = MenuItem::with_id(
        app,
        "next",
        crate::i18n::pick("下一首", "Next"),
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        crate::i18n::pick("退出", "Quit"),
        true,
        None::<&str>,
    )?;
    *TRAY_ITEMS.lock().unwrap() = Some(TrayItems {
        show: show.clone(),
        dlyrics: dlyrics.clone(),
        last_dlyrics_text: crate::i18n::pick("开启桌面歌词", "Show Desktop Lyrics").to_string(),
        pp: pp.clone(),
        prev: prev.clone(),
        next: next.clone(),
        quit: quit.clone(),
    });

    let menu = Menu::with_items(
        app,
        &[&show, &dlyrics, &sep1, &pp, &prev, &next, &sep2, &quit],
    )?;

    // 监听桌面歌词锁定与关闭事件，实时更新托盘菜单文字
    let app_lock = app.clone();
    app.listen("dlyrics://lock", move |ev| {
        if let Ok(payload) = serde_json::from_str::<serde_json::Value>(ev.payload()) {
            let locked = payload
                .get("locked")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            app_lock
                .state::<AppState>()
                .dlyrics_locked
                .store(locked, Ordering::SeqCst);
            update_dlyrics_tray(&app_lock);
        }
    });

    let app_closed = app.clone();
    app.listen("dlyrics://closed", move |_| {
        app_closed
            .state::<AppState>()
            .dlyrics_locked
            .store(false, Ordering::SeqCst);
        update_dlyrics_tray(&app_closed);
    });

    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().expect("missing app icon").clone())
        .tooltip("RustMusic")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "show" => show_main(app),
            "dlyrics" => media_control(app, "dlyrics_toggle", None),
            "pp" => media_control(app, "toggle", None),
            "prev" => media_control(app, "prev", None),
            "next" => media_control(app, "next", None),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| match ev {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Down,
                ..
            } => {
                // 左键按下即预热已挂起的主 WebView，把 Resume 与首两帧绘制重叠到按下→松开间隙
                prewarm_main_webview(tray.app_handle());
            }
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                show_main(tray.app_handle());
            }
            TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Down,
                ..
            }
            | TrayIconEvent::Enter { .. } => {
                // 仅右键按下/首次移入时同步菜单项，绝不在每次 Move 像素事件上改 Win32 菜单
                update_dlyrics_tray(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}
