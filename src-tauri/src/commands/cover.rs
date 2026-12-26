//! 远程封面缓存拉取与封面色板提取 IPC 命令（业务实现在 `crate::cover`）。

use tauri::State;

use crate::AppState;

/// 远程封面图经后端拉取落盘后返回本地路径。
#[tauri::command]
pub async fn fetch_cover(state: State<'_, AppState>, url: String) -> Result<String, String> {
    let cache_root = state.cache_root();
    let resolved = crate::cover::resolve_cover_url_if_nd(&state, url.trim())?;
    super::blocking(move || {
        let path = crate::cover::fetch_cover_to_cache(cache_root, url.clone(), resolved)?;
        #[cfg(windows)]
        crate::taskbar_lyric::thumbnail::cover_ready(&url, &path);
        Ok(path)
    }).await
}

/// 提取封面代表色板（HSL 数组），支持本地封面、远程 HTTP(S) 与 `nd-cover://`。
#[tauri::command]
pub async fn extract_cover_palette(
    state: State<'_, AppState>,
    url: String,
) -> Result<Vec<String>, String> {
    let raw = url.trim().to_string();
    let resolved = if raw.starts_with("nd-cover://") {
        crate::cover::resolve_cover_url_if_nd(&state, &raw)?
    } else {
        raw.clone()
    };
    super::blocking(move || crate::cover::extract_cover_palette(raw, resolved)).await
}
