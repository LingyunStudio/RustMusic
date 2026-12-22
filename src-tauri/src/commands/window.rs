//! 主窗口控制、内存回收、唤醒事件排空、应用信息与外部链接命令。

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::AppState;

/// 进入迷你小窗模式：记录原窗口尺寸位置，窗口缩为紧凑小窗。
#[tauri::command]
pub async fn enter_mini_mode(app: AppHandle) -> Result<(), String> {
    crate::window_geom::enter_mini_mode(&app);
    Ok(())
}

/// 退出迷你小窗模式：保存迷你窗自定义尺寸，还原为主窗口并恢复原尺寸位置。
#[tauri::command]
pub async fn exit_mini_mode(app: AppHandle) -> Result<(), String> {
    crate::window_geom::exit_mini_mode(&app);
    Ok(())
}

/// 切换主窗口无边框全屏，并同步 Win11 DWM 四角直角/圆角状态。
#[tauri::command]
pub async fn set_fullscreen(app: AppHandle, fullscreen: bool) -> Result<(), String> {
    crate::window_geom::set_main_fullscreen(&app, fullscreen)
}

/// 主动回收应用与 WebView2 工作集内存（前端在皮肤/主题/播放页/视图切换后调用）。
#[tauri::command]
pub fn trim_memory() {
    crate::webview_suspend::trim_app_memory();
}

/// 主窗口 WebView 从挂起恢复并完成首两帧重绘后的回执（触发后端即刻显窗，消除固定等待延迟）。
#[tauri::command]
pub fn main_paint_ready(app: AppHandle) {
    crate::webview_suspend::notify_main_paint_ready(&app);
}

/// 原子拉取主窗挂起期间缓存在 Rust 侧的确定性唤醒事件队列。
#[tauri::command]
pub fn drain_wake_events(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Vec<(String, serde_json::Value)> {
    let events: Vec<(String, serde_json::Value)> = {
        let mut q = state.pending_wake_events.lock();
        crate::webview_suspend::RESUMING.store(false, std::sync::atomic::Ordering::SeqCst);
        if q.is_empty() {
            return Vec::new();
        }
        q.drain(..).collect()
    };
    let hidden = app
        .get_webview_window("main")
        .map(|w| !w.is_visible().unwrap_or(true))
        .unwrap_or(false);
    if hidden {
        crate::webview_suspend::schedule_resuspend(&app);
    }
    events
}

#[tauri::command]
pub async fn get_app_info(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    Ok(json!({
        "version": app.package_info().version.to_string(),
        "dataDir": state.app_data.to_string_lossy(),
        "platform": std::env::consts::OS,
        "systemLang": crate::i18n::system_lang_code(),
    }))
}

/// 用系统默认浏览器打开链接（release notes 内的跳转用）。
#[tauri::command]
pub async fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(crate::i18n::pick("不支持的链接", "Unsupported link").into());
    }
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(&url)
        .spawn()
        .map_err(|e| format!("{}：{e}", crate::i18n::pick("打开链接失败", "Failed to open link")))?;
    Ok(())
}
