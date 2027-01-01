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
    db::save_setting(&conn, "output_device", pref.as_deref().unwrap_or(""))?;
    Ok(())
}
// ---------- 播放控制 ----------

/// 生成本地曲目音质徽标文案：
/// - 无损/PCM（具备有效采样率与位深）：展示采样率与位深（如 `44.1kHz/16bit`、`96kHz/24bit`）；
/// - 有损音频：`lofty` 入库的 `meta.bitrate` 单位已是 kbps（如 `320`），兼容极少数 bps 值（>=10000）以及旧库 `bitrate=0` 时按文件大小与时长即时兜底计算。
pub(crate) fn format_local_quality(meta: &crate::models::TrackMeta) -> String {
    if meta.bit_depth >= 16 && meta.sample_rate >= 44100 {
        let bits = meta.bit_depth.max(16);
        if meta.sample_rate % 1000 == 0 {
            return format!("{}kHz/{}bit", meta.sample_rate / 1000, bits);
        }
        return format!("{:.1}kHz/{}bit", meta.sample_rate as f64 / 1000.0, bits);
    }
    let raw_br = if meta.bitrate > 0 {
        meta.bitrate
    } else if meta.size > 0 && meta.duration > 0.5 {
        ((meta.size as f64 * 8.0) / (meta.duration * 1000.0)).round() as i64
    } else {
        0
    };
    let kbps = if raw_br >= 10_000 {
        (raw_br + 500) / 1000
    } else {
        raw_br
    };
    if kbps > 0 {
        format!("{kbps}kbps")
    } else {
        String::new()
    }
}

/// 曲库元数据 → 引擎播放信息（play_track 与预载共用）
fn track_info_from_meta(
    meta: crate::models::TrackMeta,
    local_quality: &str,
) -> crate::engine::TrackInfo {
    crate::engine::TrackInfo {
        preload_index: None,
        request_id: None,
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

/// 预载"自然播完后的下一曲"：
/// - 本地曲目（kind="track"）直接查库获取路径；
/// - 已完整落盘缓存的在线曲目（netease/qq/kugou/bilibili/navidrome）自动命中本地缓存文件，
///   主窗口在托盘 TrySuspend 挂起期间同样免唤醒、零网络开销无缝续播！
/// - 未缓存的在线曲目仍传 None（由引擎返回空预载），自然播完时走唤醒前端取链编排路径。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreloadTrack {
    pub quality: Option<String>,
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub online_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
}

#[tauri::command]
pub async fn engine_preload_next(
    state: State<'_, AppState>,
    item: Option<PreloadTrack>,
    revision: u64,
    seq: u64,
    queue_index: Option<usize>,
) -> Result<(), String> {
    let eng = engine_clone(&state);
    let info = match item {
        Some(q) => {
            let kind = q.kind.as_deref().unwrap_or("track");
            if kind == "track" {
                if let Some(tid) = q.id {
                    let conn = state.db.lock();
                    db::get_track(&conn, tid).map(|meta| {
                        let local_quality = format_local_quality(&meta);
                        track_info_from_meta(meta, &local_quality)
                    })
                } else {
                    None
                }
            } else if let Some(oid) = q.online_id.as_deref().filter(|s| !s.is_empty()) {
                let requested = q
                    .quality
                    .unwrap_or_else(|| super::source_quality(&state.db.lock(), kind));
                eng.find_cached_online_file(kind, oid, &requested)
                    .map(|(cached_path, quality)| {
                        let nid = if kind == "netease" {
                            oid.parse::<i64>().ok()
                        } else {
                            None
                        };
                        let kgid = if kind == "kugou" {
                            Some(oid.to_string())
                        } else {
                            None
                        };
                        let qid = if matches!(kind, "qq" | "bilibili" | "navidrome") {
                            Some(oid.to_string())
                        } else {
                            None
                        };
                        crate::engine::TrackInfo {
                            preload_index: None,
                            request_id: None,
                            id: None,
                            kind: kind.to_string(),
                            path: cached_path.to_string_lossy().into_owned(),
                            title: q.title.unwrap_or_default(),
                            artist: q.artist.unwrap_or_default(),
                            album: q.album.unwrap_or_default(),
                            cover: q.cover.unwrap_or_default(),
                            duration_ms: q.duration_ms.unwrap_or(0),
                            nid,
                            qid,
                            kgid,
                            quality,
                        }
                    })
            } else {
                None
            }
        }
        None => None,
    };
    eng.set_preload(
        revision,
        seq,
        info.map(|mut track| {
            track.preload_index = queue_index;
            track
        }),
    );
    Ok(())
}

#[tauri::command]
pub async fn play_track(
    state: State<'_, AppState>,
    id: i64,
    request_id: u64,
) -> Result<(), String> {
    let eng = engine_clone(&state);
    eng.begin_request(request_id)?;
    let meta = {
        let conn = state.db.lock();
        db::get_track(&conn, id).ok_or_else(|| {
            let _ = eng.finish_request(request_id);
            crate::i18n::pick("曲目不存在", "Track not found")
        })?
    };
    let local_quality = format_local_quality(&meta);
    let info = track_info_from_meta(meta, &local_quality);
    let r = super::blocking(move || eng.play_requested(request_id, info)).await;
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
    db::save_setting(
        &conn,
        "wasapi_exclusive",
        if enabled { "true" } else { "false" },
    )?;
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
pub async fn stop(
    state: State<'_, AppState>,
    request_id: Option<u64>,
    pending_only: Option<bool>,
) -> Result<(), String> {
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.stop_request(request_id, pending_only.unwrap_or(false));
        Ok(())
    })
    .await
}

/// 连续拖动进度条时仅执行最后一次 seek，丢弃已过期的解码跳过请求，防止堆积卡顿
#[tauri::command]
pub async fn seek(state: State<'_, AppState>, ms: u64) -> Result<(), String> {
    let eng = engine_clone(&state);
    let ticket = eng.reserve_seek();
    super::blocking(move || eng.seek(ms, ticket)).await
}

/// 实时调节引擎输出音量（纯原子写 + sink 增益更新，不锁 SQLite，供拖动滑块/长按快捷键高频节流调用）
#[tauri::command]
pub fn set_volume_live(state: State<'_, AppState>, v: f32) {
    engine_clone(&state).set_volume(v);
}

#[tauri::command]
pub async fn set_volume(state: State<'_, AppState>, v: f32) -> Result<(), String> {
    engine_clone(&state).set_volume(v);
    let conn = state.db.lock();
    db::save_setting(&conn, "volume", &format!("{}", v))?;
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
    db::save_setting(&conn, "speed", &format!("{}", v))?;
    Ok(())
}

#[tauri::command]
pub async fn set_eq(
    state: State<'_, AppState>,
    gains: Vec<f32>,
    enabled: bool,
    preamp: Option<f32>,
    anti_clip: Option<bool>,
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
    let eng = engine_clone(&state);
    eng.eq.set(arr, enabled);
    if let Some(p) = preamp {
        eng.eq.set_preamp(p);
    }
    if let Some(ac) = anti_clip {
        eng.eq.set_anti_clip(ac);
    }
    let guard = state.db.lock();
    let conn = guard.unchecked_transaction().map_err(|e| e.to_string())?;
    db::save_setting(&conn, "eq_gains", &serde_json::to_string(&gains).unwrap())?;
    db::save_setting(&conn, "eq_enabled", &enabled.to_string())?;
    if let Some(p) = preamp {
        db::save_setting(&conn, "eq_preamp", &format!("{}", p.clamp(-12.0, 12.0)))?;
    }
    if let Some(ac) = anti_clip {
        db::save_setting(&conn, "eq_anti_clip", if ac { "true" } else { "false" })?;
    }
    conn.commit().map_err(|e| e.to_string())
}

/// 音频 DSP 高级开关：响度均衡（B 站实时分析 / ReplayGain）与倍速保持原调（WSOLA）
#[tauri::command]
pub async fn set_audio_dsp(
    state: State<'_, AppState>,
    replay_gain: Option<bool>,
    pitch_preserve: Option<bool>,
) -> Result<(), String> {
    let eng = engine_clone(&state);
    if let Some(rg) = replay_gain {
        eng.eq.set_replay_gain_enabled(rg);
    }
    if let Some(pp) = pitch_preserve {
        eng.set_pitch_preserve(pp);
    }
    let conn = state.db.lock();
    if let Some(rg) = replay_gain {
        db::save_setting(&conn, "replay_gain", if rg { "true" } else { "false" })?;
    }
    if let Some(pp) = pitch_preserve {
        db::save_setting(&conn, "pitch_preserve", if pp { "true" } else { "false" })?;
    }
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

#[cfg(test)]
mod tests {
    use super::format_local_quality;
    use crate::models::TrackMeta;

    #[test]
    fn local_quality_preserves_kbps_and_estimates_fallback() {
        let mp3 = TrackMeta {
            bitrate: 320,
            sample_rate: 44100,
            bit_depth: 0,
            ..TrackMeta::default()
        };
        assert_eq!(format_local_quality(&mp3), "320kbps");

        let legacy_bps = TrackMeta {
            bitrate: 192_000,
            ..TrackMeta::default()
        };
        assert_eq!(format_local_quality(&legacy_bps), "192kbps");

        let vbr_zero_br = TrackMeta {
            bitrate: 0,
            size: 4_000_000,
            duration: 200.0,
            ..TrackMeta::default()
        };
        assert_eq!(format_local_quality(&vbr_zero_br), "160kbps");

        let flac_cd = TrackMeta {
            bitrate: 986,
            sample_rate: 44100,
            bit_depth: 16,
            ..TrackMeta::default()
        };
        assert_eq!(format_local_quality(&flac_cd), "44.1kHz/16bit");

        let hires = TrackMeta {
            bitrate: 3200,
            sample_rate: 96000,
            bit_depth: 24,
            ..TrackMeta::default()
        };
        assert_eq!(format_local_quality(&hires), "96kHz/24bit");
    }
}
