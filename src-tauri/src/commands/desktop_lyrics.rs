//! 桌面歌词窗口 / Linux 菜单栏歌词 / Windows 任务栏歌词 IPC 命令（薄封装层）。

use tauri::{AppHandle, State};

use crate::db;
use crate::AppState;

#[tauri::command]
pub async fn desktop_lyrics_open(app: AppHandle) -> Result<(), String> {
    crate::desktop_lyrics::open(app).await
}

#[tauri::command]
pub async fn desktop_lyrics_close(app: AppHandle) -> Result<(), String> {
    crate::desktop_lyrics::close(app).await
}

#[tauri::command]
pub fn dlyrics_set_state(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<(), String> {
    crate::desktop_lyrics::set_state(&app, &state, payload);
    Ok(())
}

#[tauri::command]
pub fn dlyrics_get_state(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(crate::desktop_lyrics::get_state(&state))
}

#[tauri::command]
pub fn dlyrics_media_control(app: AppHandle, action: String) -> Result<(), String> {
    crate::media_control::dispatch(&app, &action, None);
    Ok(())
}

#[tauri::command]
pub async fn desktop_lyrics_unlock(app: AppHandle) -> Result<(), String> {
    crate::desktop_lyrics::unlock(app).await
}

#[tauri::command]
pub async fn desktop_lyrics_set_always_top(
    state: State<'_, AppState>,
    on: bool,
) -> Result<(), String> {
    let conn = state.db.lock();
    let _ = db::set_setting(&conn, "dlyrics_always_top", if on { "1" } else { "0" });
    Ok(())
}

#[tauri::command]
pub async fn desktop_lyrics_is_open(app: AppHandle) -> Result<bool, String> {
    Ok(crate::desktop_lyrics::is_open(&app))
}

// ---------- 菜单栏歌词（Linux / GNOME 顶栏） ----------

#[tauri::command]
pub async fn dlyrics_menubar_line(line: String, color: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        super::blocking(move || {
            crate::desktop_lyrics::menubar_write_line(&line, color.as_deref().unwrap_or(""))
        })
        .await?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (line, color);
    }
    Ok(())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn menubar_extension_install() -> Result<String, String> {
    super::blocking(crate::desktop_lyrics::menubar_extension_install_blocking).await
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn menubar_extension_install() -> Result<String, String> {
    Err(crate::i18n::pick(
        "菜单栏歌词仅支持 Linux（GNOME 顶栏）",
        "Menu bar lyrics are only supported on Linux (GNOME Top Bar)",
    )
    .into())
}

// ---------- 任务栏歌词（Windows） ----------

#[tauri::command]
pub async fn dlyrics_taskbar_line(line: String, color: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::push_line(line, color);
    #[cfg(not(windows))]
    {
        let _ = (line, color);
    }
    Ok(())
}

#[tauri::command]
pub async fn taskbar_lyrics_set_enabled(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::taskbar_lyric::set_enabled(on);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into())
    }
}

#[tauri::command]
pub async fn taskbar_lyrics_list_displays(
) -> Result<Vec<crate::taskbar_lyric::DisplayInfo>, String> {
    #[cfg(windows)]
    {
        super::blocking(|| Ok(crate::taskbar_lyric::list_displays())).await
    }
    #[cfg(not(windows))]
    {
        Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into())
    }
}

#[tauri::command]
pub async fn taskbar_lyrics_set_display(display: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::taskbar_lyric::set_display(display);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = display;
        Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into())
    }
}

#[tauri::command]
pub fn taskbar_lyrics_set_mode(mode: String) {
    #[cfg(windows)]
    crate::taskbar_lyric::set_mode(&mode);
    #[cfg(not(windows))]
    let _ = mode;
}

#[tauri::command]
pub async fn dlyrics_taskbar_set_lines(
    lines: Vec<crate::models::LyricLine>,
    offset: i64,
) -> Result<(), String> {
    crate::taskbar_lyric::set_lines(lines, offset);
    Ok(())
}

#[tauri::command]
pub async fn dlyrics_taskbar_color(color: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::set_color(color);
    #[cfg(not(windows))]
    {
        let _ = color;
    }
    Ok(())
}
