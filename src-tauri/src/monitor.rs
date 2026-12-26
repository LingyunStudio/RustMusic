//! 后台监控循环：播放进度事件推送 / SMTC 同步 / 自然播完检测 / 输出设备热切换监听。
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Manager};

use crate::webview_suspend::emit_to_frontend;
use crate::AppState;

#[derive(Default)]
struct OutputProgress {
    last: Option<(u64, u64)>,
    unchanged: u8,
}

impl OutputProgress {
    fn stalled(&mut self, sample: Option<(u64, u64)>) -> Option<(u64, u64)> {
        if sample.is_some() && self.last == sample {
            self.unchanged += 1;
        } else {
            self.unchanged = 0;
        }
        self.last = sample;
        // 每两秒一次，持续六秒没有解码进展才尝试修复。
        if self.unchanged >= 3 {
            self.unchanged = 0;
            sample
        } else {
            None
        }
    }
}

#[cfg(test)]
mod progress_tests {
    use super::OutputProgress;

    #[test]
    fn stalled_only_after_three_unchanged_intervals_on_same_track() {
        let mut checker = OutputProgress::default();
        for sample in [Some((1, 0)), Some((1, 0)), Some((2, 0)), Some((2, 0)),
            Some((2, 30)), Some((2, 30)), None, None, Some((2, 30)), Some((2, 30)), Some((2, 30))]
        {
            assert_eq!(checker.stalled(sample), None);
        }
        assert_eq!(checker.stalled(Some((2, 30))), Some((2, 30)));
        assert_eq!(checker.stalled(Some((2, 30))), None);
        assert_eq!(checker.stalled(Some((2, 50))), None);
    }
}

/// 监听系统默认输出设备变化（耳机插入/拔出、切换默认设备）：
/// 用户未固定设备时自动重建输出流跟到新默认设备，并通知前端刷新设置页。
/// cpal/Windows 无设备变更回调，用轮询实现（2s 间隔，仅查名字开销可忽略）。
pub(crate) fn device_watcher(app: AppHandle) {
    let eng = app.state::<AppState>().engine.clone();
    // 用 WASAPI 完整 FriendlyName 比较（cpal name() 对蓝牙等设备只有「耳机」短词，
    // 不同设备的短名可能相同，会导致变化检测失灵）
    let mut last_default = crate::engine::default_device_display_name();
    let mut progress = OutputProgress::default();
    loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let now_default = crate::engine::default_device_display_name();
        let stalled = progress.stalled(eng.shared_progress());
        if now_default.is_empty() {
            // 显示器或扩展坞离线期间，不覆盖用户首选设备。即使恢复后同名也重新开流。
            last_default.clear();
            continue;
        }
        // 用户固定了设备时每轮都检查其是否仍在线（拔掉非默认 USB DAC 时系统默认
        // 设备不变，不能依赖 default_changed 才触发回退）
        let switch = match eng.device_preference() {
            Some(pref) => !eng.is_known_device(&pref),
            None => now_default != last_default,
        };
        if !switch {
            last_default = now_default;
            if let Err(err) = eng.recover_shared_output(stalled) {
                eprintln!("[engine] 输出流恢复失败，将重试: {err}");
            }
            continue;
        }
        eprintln!("[engine] 默认输出设备变更 → 切到 {now_default}");
        if eng.switch_output_device(None).is_ok() {
            last_default = now_default;
            progress = OutputProgress::default();
            let _ = app.emit(
                "device://changed",
                serde_json::json!({ "current": eng.current_device_name() }),
            );
        }
    }
}
pub(crate) fn monitor(app: AppHandle) {
    let eng = app.state::<AppState>().engine.clone();
    let mut was_active = false;
    let mut last_dlyrics_pos = None;
    let mut last_dlyrics_playing = false;
    let mut last_pos_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    let mut last_dlyrics_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    let mut last_smtc = std::time::Instant::now() - std::time::Duration::from_secs(1);

    let mut diag = 0u32;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(120));

        // 后端睡眠定时检查：即使主窗口隐藏挂起也准时停播
        let sleep_dl = app.state::<AppState>().sleep_deadline_ms.load(Ordering::Relaxed);
        if sleep_dl > 0 {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            if now_ms >= sleep_dl
                && app
                    .state::<AppState>()
                    .sleep_deadline_ms
                    .compare_exchange(sleep_dl, 0, Ordering::SeqCst, Ordering::Relaxed)
                    .is_ok()
            {
                eng.stop();
                emit_to_frontend(&app, "player://sleep-ended", serde_json::json!({}), true);
            }
        }

        // 先于 is_active() 采样重建/切歌标志，再于判定处二次采样，消除 TOCTOU 误判自然播完
        let busy_before = eng.is_busy();
        let active = eng.is_active();
        let paused = eng.user_paused.load(Ordering::Relaxed);
        let playing = active && !paused;
        let played_pos = eng.played_pos_ms();

        // 任务栏歌词自动换行：仅在功能开启时推进，且仅无同步歌词时才读取当前曲目标题
        if crate::taskbar_lyric::is_enabled() {
            crate::taskbar_lyric::auto_tick(played_pos, eng.dur_ms.load(Ordering::Relaxed), playing, || {
                eng.current
                    .read()
                    .as_ref()
                    .map(|t| format!("♪ {}", t.title.trim()))
            });
        }

        // 桌面歌词实时进度驱动：直接由后端推送到 desktop-lyrics 窗口，
        // 即使主窗口隐藏并 TrySuspend 挂起，桌面歌词依然独立流畅同步
        let dlyrics = app.get_webview_window("desktop-lyrics")
            .filter(|w| w.is_visible().unwrap_or(false));
        #[cfg(windows)]
        if let Some(win) = &dlyrics {
            crate::desktop_lyrics::keep_above_taskbar(win);
        }
        let dlyrics_visible = dlyrics.is_some();
        #[cfg(windows)]
        crate::taskbar_lyric::thumbnail::sync(
            eng.current.read().as_ref(), played_pos, playing, dlyrics_visible,
            app.state::<AppState>().dlyrics_locked.load(Ordering::Relaxed),
        );
        if dlyrics_visible
            && (playing != last_dlyrics_playing
                || (!playing && Some(played_pos) != last_dlyrics_pos)
                || (playing
                    && last_dlyrics_emit.elapsed() >= std::time::Duration::from_millis(250)))
        {
            last_dlyrics_pos = Some(played_pos);
            last_dlyrics_emit = std::time::Instant::now();
            last_dlyrics_playing = playing;
            let _ = app.emit_to(
                "desktop-lyrics",
                "dlyrics://pos",
                serde_json::json!({
                    "pos": played_pos,
                    "dur": eng.dur_ms.load(Ordering::Relaxed),
                    "playing": playing,
                    "speed": eng.speed(),
                }),
            );
        } else if !dlyrics_visible {
            last_dlyrics_pos = None;
            last_dlyrics_playing = playing;
        }

        diag += 1;
        if cfg!(debug_assertions) && diag % 40 == 0 {
            eprintln!(
                "[monitor] active={} paused={} stopped={} pos={} played={} dur={}",
                active,
                paused,
                eng.stopped.load(Ordering::Relaxed),
                eng.pos_ms.load(Ordering::Relaxed),
                played_pos,
                eng.dur_ms.load(Ordering::Relaxed),
            );
        }

        if playing {
            if last_pos_emit.elapsed() >= std::time::Duration::from_millis(250) {
                last_pos_emit = std::time::Instant::now();
                let payload = serde_json::json!({
                    "pos": played_pos,
                    "dur": eng.dur_ms.load(Ordering::Relaxed),
                });
                // WebView 挂起时进度帧可丢（恢复后由 resync 补发），不值得唤醒
                emit_to_frontend(&app, "player://pos", payload, false);
            }
            // 同步系统媒体浮窗（SMTC）进度，每秒刷新一次
            if last_smtc.elapsed() >= std::time::Duration::from_secs(1) {
                last_smtc = std::time::Instant::now();
                eng.notify_smtc_pos();
            }
        }

        // 一首曲目自然播完（非暂停、非手动停止；FLAC 重建 / 换曲瞬间 sink 短暂为空，跳过）
        let busy_after = eng.is_busy();
        if was_active
            && !active
            && !paused
            && !eng.stopped.load(Ordering::Relaxed)
            && !eng.has_pending_request()
            && !busy_before
            && !busy_after
        {
            // 预载下一曲（本库曲目）：引擎直接起播，挂起期间也无缝连续，
            // 前端通过 player://state 事件同步（start() 内部发出）。
            // 预载缺失/起播失败 → 原有编排路径：唤醒前端做切歌决策
            if let Some((revision, info)) = eng.take_preload() {
                let preload_id = info.id;
                let preload_kind = info.kind.clone();
                let preload_online_rid = match info.kind.as_str() {
                    "netease" => info.nid.map(|n| n.to_string()),
                    "kugou" => info.kgid.clone(),
                    "qq" | "bilibili" | "navidrome" => info.qid.clone(),
                    _ => None,
                };
                let preload_path = info.path.clone();
                let preload_title = info.title.clone();
                let preload_artist = info.artist.clone();
                let preload_album = info.album.clone();
                let preload_cover = info.cover.clone();
                let preload_dur_ms = info.duration_ms;
                match eng.play_preloaded(revision, info) {
                    Ok(()) => {
                        // 补记播放统计并同步加载本地或已缓存的在线歌词到任务栏与桌面歌词（主窗挂起时也不丢词）
                        let loaded_lyrics = if let Some(tid) = preload_id {
                            let st = app.state::<AppState>();
                            let conn = st.db.lock();
                            crate::db::record_play(&conn, tid);
                            // 播放统计由前端按开播 seq 增量更新，避免恢复时重拉整库和目录。
                            crate::lyrics::load_local_lyrics_sync(&conn, tid, &preload_path)
                        } else if let Some(ref rid) = preload_online_rid {
                            let st = app.state::<AppState>();
                            let conn = st.db.lock();
                            crate::db::record_play_online(
                                &conn,
                                &preload_kind,
                                rid,
                                &preload_title,
                                &preload_artist,
                                &preload_album,
                                &preload_cover,
                                preload_dur_ms as i64,
                                "",
                                false,
                            );
                            st.recent_rev.fetch_add(1, Ordering::Relaxed);
                            let cache_kind = crate::db::online_lyrics_cache_kind(&preload_kind);
                            crate::db::get_lyrics_cache(&conn, cache_kind, rid)
                                .and_then(|raw| serde_json::from_str::<crate::models::LyricsPayload>(&raw).ok())
                        } else {
                            None
                        };
                        if let Some(ref lp) = loaded_lyrics {
                            let offset = app
                                .state::<AppState>()
                                .dlyrics_state
                                .lock()
                                .get("lyricOffsetMs")
                                .and_then(|v| v.as_i64())
                                .unwrap_or_default();
                            crate::taskbar_lyric::set_lines(lp.lines.clone(), offset);
                        } else {
                            crate::taskbar_lyric::set_lines(vec![], 0);
                        }
                        // 更新 Rust 托管的桌面歌词状态并直推 desktop-lyrics 窗口
                        let st = app.state::<AppState>();
                        let merged = {
                            let mut guard = st.dlyrics_state.lock();
                            if !guard.is_object() {
                                *guard = serde_json::json!({});
                            }
                            if let Some(obj) = guard.as_object_mut() {
                                obj.insert("pos".into(), serde_json::json!(eng.played_pos_ms()));
                                obj.insert(
                                    "dur".into(),
                                    serde_json::json!(eng.dur_ms.load(Ordering::Relaxed)),
                                );
                                obj.insert(
                                    "playing".into(),
                                    serde_json::json!(!eng.user_paused.load(Ordering::Relaxed)),
                                );
                                obj.insert("speed".into(), serde_json::json!(eng.speed()));
                                obj.insert("title".into(), serde_json::json!(preload_title));
                                obj.insert("artist".into(), serde_json::json!(preload_artist));
                                if let Some(ref lp) = loaded_lyrics {
                                    obj.insert("synced".into(), serde_json::json!(lp.synced));
                                    obj.insert(
                                        "lines".into(),
                                        serde_json::to_value(&lp.lines).unwrap_or(serde_json::json!([])),
                                    );
                                } else {
                                    obj.insert("synced".into(), serde_json::json!(false));
                                    obj.insert("lines".into(), serde_json::json!(null));
                                }
                            }
                            guard.clone()
                        };
                        if app.get_webview_window("desktop-lyrics").is_some() {
                            let _ = app.emit_to("desktop-lyrics", "dlyrics://state", merged);
                        }
                    }
                    Err(e) if e == crate::engine::SUPERSEDED => {}
                    Err(e) => {
                        eprintln!("[monitor] 预载续播失败: {e} → 回落前端编排");
                        emit_to_frontend(&app, "player://ended", serde_json::json!({}), true);
                    }
                }
            } else {
                // 队列/循环逻辑在前端：挂起中也要唤醒投递，否则托盘播放不连续
                emit_to_frontend(&app, "player://ended", serde_json::json!({}), true);
            }
        }
        was_active = active || busy_after;
    }
}
