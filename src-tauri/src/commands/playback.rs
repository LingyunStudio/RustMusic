//! 播放控制：本地曲目播放 / 播放状态 / 音量、倍速、均衡器 / 输出设备

use serde_json::json;
use tauri::State;

use crate::db;
use crate::AppState;

use super::engine_clone;

// 只解析已排入队列的音源，不触发播放记录、状态推送、登录弹窗或音质切换提示。
pub(crate) fn preload_url(app: &tauri::AppHandle, q: &PreloadTrack) -> Option<String> {
    use tauri::Manager;
    use crate::provider_auth;
    let state = app.state::<AppState>();
    let kind = q.kind.as_deref()?;
    let id = q.online_id.as_deref()?;
    let quality = super::resolve_quality(kind, &super::source_quality(&state.db.lock(), kind));
    match kind {
        "netease" => Some(crate::netease::song_url(id.parse().ok()?, provider_auth::netease_cookie().as_deref(), &quality).ok()??.0),
        "qq" => {
            let session = provider_auth::load_qq_session(&state)?;
            Some(crate::qq::song_url(id, q.media_mid.as_deref().unwrap_or(""), &session.musicid,
                &session.musickey, &quality, q.vip.unwrap_or(false)).ok()?.0)
        }
        "kugou" => {
            let (token, user) = provider_auth::kg_credential(&state);
            Some(crate::kugou::song_url(id, q.album_audio_id.unwrap_or(0), q.album_id.unwrap_or(0),
                q.hq_hash.as_deref().unwrap_or(""), q.sq_hash.as_deref().unwrap_or(""),
                q.super_hash.as_deref().unwrap_or(""), q.vip.unwrap_or(false), &token, &user, &quality).ok()?.0)
        }
        "bilibili" => {
            let (bvid, cid) = crate::bilibili::parse_rid(id).ok()?;
            Some(crate::bilibili::audio_stream(&bvid, cid, provider_auth::bili_cookies_opt().as_ref()).ok()?.0)
        }
        "navidrome" => {
            let (server, username) = {
                let db = state.db.lock();
                (db::get_setting(&db, "navidrome_server")?, db::get_setting(&db, "navidrome_username")?)
            };
            crate::navidrome::stream_url(&server, &username, id).ok()
        }
        _ => None,
    }
}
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
        preload_index: None,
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

/// 队列前瞻，首项保留原先的本地自动续播语义。
#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreloadTrack {
    pub media_mid: Option<String>,
    pub vip: Option<bool>,
    pub album_audio_id: Option<u64>,
    pub album_id: Option<u64>,
    pub hq_hash: Option<String>,
    pub sq_hash: Option<String>,
    pub super_hash: Option<String>,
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
    items: Vec<PreloadTrack>,
    revision: u64,
    seq: u64,
    queue_index: Option<usize>,
) -> Result<(), String> {
    let eng = engine_clone(&state);
    let info = match items.first().filter(|_| queue_index.is_some()).cloned() {
        Some(q) => {
            let kind = q.kind.as_deref().unwrap_or("track");
            if kind == "track" {
                if let Some(tid) = q.id {
                    let conn = state.db.lock();
                    db::get_track(&conn, tid).map(|meta| {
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
                } else {
                    None
                }
            } else if let Some(oid) = q.online_id.as_deref().filter(|s| !s.is_empty()) {
                eng.find_cached_online_file(kind, oid).map(|cached_path| {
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
                        quality: None,
                    }
                })
            } else {
                None
            }
        }
        None => None,
    };
    let mut targets = Vec::new();
    for (index, item) in items.into_iter().take(5).enumerate() {
        let path = if index == 0 && info.is_some() {
            info.as_ref().map(|t| t.path.clone())
        } else if item.kind.as_deref() == Some("track") {
            item.id.and_then(|id| db::get_track_path(&state.db.lock(), id))
        } else {
            item.kind.as_deref().zip(item.online_id.as_deref())
                .and_then(|(kind, id)| eng.find_cached_online_file(kind, id))
                .map(|p| p.to_string_lossy().into_owned())
        };
        if let Some(path) = path {
            targets.push(crate::engine::WarmTarget::File(path));
        } else if item.online_id.is_some() {
            targets.push(crate::engine::WarmTarget::Online(item));
        }
    }
    eng.set_preload(revision, seq, info.map(|mut track| {
        track.preload_index = queue_index;
        track
    }), targets);
    Ok(())
}

#[tauri::command]
pub async fn play_track(state: State<'_, AppState>, id: i64, request_id: u64) -> Result<(), String> {
    let eng = engine_clone(&state);
    eng.begin_request(request_id)?;
    let meta = {
        let conn = state.db.lock();
        db::get_track(&conn, id).ok_or_else(|| {
            let _ = eng.finish_request(request_id);
            crate::i18n::pick("曲目不存在", "Track not found")
        })?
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
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.stop();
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
    let conn = state.db.lock();
    db::set_setting(&conn, "eq_gains", &serde_json::to_string(&gains).unwrap());
    db::set_setting(&conn, "eq_enabled", &enabled.to_string());
    if let Some(p) = preamp {
        db::set_setting(&conn, "eq_preamp", &format!("{}", p.clamp(-12.0, 12.0)));
    }
    if let Some(ac) = anti_clip {
        db::set_setting(&conn, "eq_anti_clip", if ac { "true" } else { "false" });
    }
    Ok(())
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
        db::set_setting(&conn, "replay_gain", if rg { "true" } else { "false" });
    }
    if let Some(pp) = pitch_preserve {
        db::set_setting(&conn, "pitch_preserve", if pp { "true" } else { "false" });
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
