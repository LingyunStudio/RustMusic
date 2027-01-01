//! 命令层：按业务域拆分为薄 IPC 子模块，对外仍以 `commands::命令名` 统一暴露
//! （`pub use` 再导出，`main.rs` 的 `generate_handler!` 注册路径保持不变）。
mod bilibili;
mod cover;
mod desktop_lyrics;
mod download;
mod kugou;
mod library;
mod lyrics;
mod navidrome;
mod netease;
mod playback;
mod playlists;
mod qq;
pub(crate) mod quality;
mod recognize;
mod settings;
mod skin;
mod sources;
mod updater;
mod window;

pub use bilibili::*;
pub use cover::*;
pub use desktop_lyrics::*;
pub use download::*;
pub use kugou::*;
pub use library::*;
pub use lyrics::*;
pub use navidrome::*;
pub use netease::*;
pub use playback::*;
pub use playlists::*;
pub use qq::*;
pub use recognize::*;
pub use settings::*;
pub use skin::*;
pub use sources::*;
pub use updater::*;
pub use window::*;

pub(crate) use quality::{
    netease_level_label, netease_level_rank, notify_quality_fallback, quality_tag, resolve_quality,
    source_quality,
};

use tauri::State;

use crate::db;
use crate::engine::TrackInfo;
use crate::AppState;

/// 全部命令共用：克隆引擎句柄。Engine 内部以细粒度 RwLock/原子量管理状态，
/// 命令层不持有任何全局锁。
pub(crate) fn engine_clone(state: &State<AppState>) -> std::sync::Arc<crate::engine::Engine> {
    state.engine.clone()
}

/// 先登记点播，再交给阻塞线程取链。定时停止或后续点播也会使迟到的错误失效。
async fn resolve_play(
    app: tauri::AppHandle,
    request_id: u64,
    task: impl FnOnce(&tauri::AppHandle) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    use tauri::Manager;
    let engine = engine_clone(&app.state::<AppState>());
    engine.begin_request(request_id)?;
    let result = blocking(move || task(&app)).await;
    if result.is_err() {
        engine.finish_request(request_id)?;
    } else {
        engine.check_request(request_id)?;
    }
    result
}

/// 在线曲目"最近播放"入库（起播成功后调用）：rid 按 kind 从 TrackInfo 推导。
pub(crate) fn record_online_play(
    state: &State<AppState>,
    info: &TrackInfo,
    media_mid: &str,
    vip: bool,
) {
    let rid = match info.kind.as_str() {
        "netease" => info.nid.map(|n| n.to_string()).unwrap_or_default(),
        "kugou" => info.kgid.clone().unwrap_or_default(),
        _ => info.qid.clone().unwrap_or_default(),
    };
    if rid.is_empty() {
        return;
    }
    let conn = state.db.lock();
    db::record_play_online(
        &conn,
        &info.kind,
        &rid,
        &info.title,
        &info.artist,
        &info.album,
        &info.cover,
        info.duration_ms as i64,
        media_mid,
        vip,
    );
    drop(conn);
    state
        .recent_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

/// 同步阻塞任务（网络请求 / 凭据管理器 / 大文件 IO）统一放到阻塞线程池执行。
pub(crate) async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| {
            crate::i18n::pick(
                format!("后台任务失败：{e}"),
                format!("Background task failed: {e}"),
            )
        })?
}
