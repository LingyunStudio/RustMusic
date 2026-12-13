//! 播放控制：本地曲目播放 / 播放状态 / 音量、倍速、均衡器 / 输出设备

use serde_json::json;
use tauri::State;

use crate::db;
use crate::AppState;

use super::engine_clone;
// ---------- 输出设备 ----------

/// 枚举输出设备 + 当前生效的设备名
#[tauri::command]
pub async fn list_output_devices(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let engine = engine_clone(&state);
    super::blocking(move || {
        let devices = engine.list_output_devices();
        Ok(json!({
            "devices": devices,
            "current": engine.current_device_name(),
            "preference": engine.device_preference(),
        }))
    })
    .await
}

/// 切换输出设备；name 为空 = 跟随系统默认（并持久化偏好）
#[tauri::command]
pub async fn set_output_device(
    state: State<'_, AppState>,
    name: Option<String>,
) -> Result<(), String> {
    let engine = engine_clone(&state);
    let pref = name.filter(|s| !s.is_empty());
    let pref_clone = pref.clone();
    super::blocking(move || engine.switch_output_device(pref_clone.as_deref())).await?;
    let conn = state.db.lock();
    db::set_setting(&conn, "output_device", pref.as_deref().unwrap_or(""));
    Ok(())
}
// ---------- 播放控制 ----------

/// 曲库元数据 → 引擎播放信息（play_track 与预载共用）
fn track_info_from_meta(
    meta: crate::models::TrackMeta,
    local_quality: &str,
) -> crate::engine::TrackInfo {
    crate::engine::TrackInfo {
        id: Some(meta.id),
        kind: "track".into(),
        path: meta.path,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        cover: meta.cover,
        duration_ms: (meta.duration * 1000.0) as u64,
        nid: None,
        qid: None,
        kgid: None,
        quality: (!local_quality.is_empty()).then_some(local_quality.to_string()),
    }
}

/// 预载"自然播完后的下一曲"（仅本库曲目可由引擎直接起播）：
/// 自然播完引擎直接续播，挂起期间也无缝；在线曲目取链需要前端
///（登录态+网络），前端传 None 走原有唤醒编排路径
#[derive(serde::Deserialize)]
pub struct PreloadTrack {
    pub id: i64,
}

#[tauri::command]
pub async fn engine_preload_next(
    state: State<'_, AppState>,
    item: Option<PreloadTrack>,
) -> Result<(), String> {
    let info = match item {
        Some(q) => {
            let conn = state.db.lock();
            db::get_track(&conn, q.id).map(|meta| {
                let local_quality = if meta.bit_depth >= 16 && meta.sample_rate >= 44100 {
                    format!(
                        "{}kHz/{}bit",
                        meta.sample_rate / 1000,
                        meta.bit_depth.max(16)
                    )
                } else if meta.bitrate > 0 {
                    format!("{}kbps", meta.bitrate / 1000)
                } else {
                    String::new()
                };
                track_info_from_meta(meta, &local_quality)
            })
        }
        None => None,
    };
    engine_clone(&state).set_preload(info);
    Ok(())
}

#[tauri::command]
pub async fn play_track(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let meta = {
        let conn = state.db.lock();
        db::get_track(&conn, id).ok_or_else(|| crate::i18n::pick("曲目不存在", "Track not found"))?
    };
    let local_quality = if meta.bit_depth >= 16 && meta.sample_rate >= 44100 {
        format!(
            "{}kHz/{}bit",
            meta.sample_rate / 1000,
            meta.bit_depth.max(16)
        )
    } else if meta.bitrate > 0 {
        format!("{}kbps", meta.bitrate / 1000)
    } else {
        String::new()
    };
    let info = track_info_from_meta(meta, &local_quality);
    let eng = engine_clone(&state);
    let r = super::blocking(move || eng.play_file(info)).await;
    // 开播成功才计入播放次数/最近播放：文件损坏等播放失败不计
    if r.is_ok() {
        let conn = state.db.lock();
        db::record_play(&conn, id);
    }
    r
}
/// WASAPI 独占模式开关（切换后下一首生效）
#[tauri::command]
pub async fn set_wasapi_exclusive(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let eng = engine_clone(&state);
    eng.set_exclusive_enabled(enabled);
    // 关闭独占时立即停止会话、把设备还给系统混音器，并从当前进度切回共享续播
    if !enabled {
        let _ = super::blocking(move || {
            if let Err(e) = eng.stop_exclusive_resume_shared() {
                eprintln!("[engine] 关闭独占切回共享失败: {e}");
            }
            Ok(())
        })
        .await;
    }
    let conn = state.db.lock();
    db::set_setting(
        &conn,
        "wasapi_exclusive",
        if enabled { "true" } else { "false" },
    );
    Ok(())
}
#[tauri::command]
pub async fn play_pause(state: State<'_, AppState>) -> Result<(), String> {
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.toggle();
        Ok(())
    })
    .await
}

/// 当前播放状态快照（含进度）。WebView 挂起恢复窗口期的事件推送可能丢失，
/// 前端恢复后主动拉取本命令做权威同步，不依赖任何固定延迟的补发。
#[tauri::command]
pub async fn get_play_state(
    state: State<'_, AppState>,
) -> Result<Option<crate::engine::PlayStateSnapshot>, String> {
    Ok(engine_clone(&state).snapshot())
}

#[tauri::command]
pub async fn pause(state: State<'_, AppState>) -> Result<(), String> {
    engine_clone(&state).pause();
    Ok(())
}

#[tauri::command]
pub async fn resume(state: State<'_, AppState>) -> Result<(), String> {
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.resume();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn stop(state: State<'_, AppState>) -> Result<(), String> {
    engine_clone(&state).stop();
    Ok(())
}

/// 连续拖动进度条时仅执行最后一次 seek，丢弃已过期的解码跳过请求，防止堆积卡顿
static SEEK_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
pub async fn seek(state: State<'_, AppState>, ms: u64) -> Result<(), String> {
    let gen = SEEK_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let eng = engine_clone(&state);
    super::blocking(move || {
        if SEEK_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
            return Ok(());
        }
        eng.seek(ms)
    })
    .await
}

#[tauri::command]
pub async fn set_volume(state: State<'_, AppState>, v: f32) -> Result<(), String> {
    engine_clone(&state).set_volume(v);
    let conn = state.db.lock();
    db::set_setting(&conn, "volume", &format!("{}", v));
    Ok(())
}

#[tauri::command]
pub async fn set_speed(state: State<'_, AppState>, v: f32) -> Result<(), String> {
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.set_speed(v);
        Ok(())
    })
    .await?;
    let conn = state.db.lock();
    db::set_setting(&conn, "speed", &format!("{}", v));
    Ok(())
}

#[tauri::command]
pub async fn set_eq(
    state: State<'_, AppState>,
    gains: Vec<f32>,
    enabled: bool,
) -> Result<(), String> {
    if gains.len() != 10 {
        return Err(crate::i18n::pick(
            "均衡器需要 10 个频段的增益",
            "Equalizer requires 10 band gain values",
        )
        .into());
    }
    let mut arr = [0f32; 10];
    arr.copy_from_slice(&gains);
    engine_clone(&state).eq.set(arr, enabled);
    let conn = state.db.lock();
    db::set_setting(&conn, "eq_gains", &serde_json::to_string(&gains).unwrap());
    db::set_setting(&conn, "eq_enabled", &enabled.to_string());
    Ok(())
}

/// 皮肤音频律动开关：前端在律动层挂载/卸载与窗口可见性变化时调用，
/// 关闭时分析线程空转（每 tick 一次原子读），不空发事件
#[tauri::command]
pub fn fx_set_enabled(state: State<'_, AppState>, enabled: bool) {
    engine_clone(&state).fx.set_enabled(enabled);
    #[cfg(debug_assertions)]
    eprintln!(
        "[fx] spectrum {}",
        if enabled { "enabled" } else { "disabled" }
    );
}

/// 同步睡眠定时截止时间戳（UTC 毫秒，0 = 取消）：
/// 交由后端 monitor 线程直接触发停播，确保主窗口隐藏挂起期间睡眠定时依然准时生效
#[tauri::command]
pub fn sleep_timer_set(state: State<'_, AppState>, deadline_ms: u64) {
    state
        .sleep_deadline_ms
        .store(deadline_ms, std::sync::atomic::Ordering::SeqCst);
}
