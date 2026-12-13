//! 听歌识曲 Tauri 命令：实时监听本机播放音频 / 麦克风并流式推送电平与阶段事件。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::recognize::{self, CaptureMode, RecognizeHit, RecognizeResult};
use crate::AppState;

static SESSION_GEN: AtomicU64 = AtomicU64::new(0);
static ACTIVE_STOP: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

/// 取消当前正在进行的听歌识曲会话
#[tauri::command]
pub fn recognize_stop() {
    SESSION_GEN.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = ACTIVE_STOP.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Release);
        }
    }
}

/// 开始听歌识曲：默认监听本机播放音频（loopback），可选 mic；
/// 识别成功后自动并行匹配用户勾选的音源（netease / qq / kugou）。
#[tauri::command]
pub async fn recognize_start(
    app: AppHandle,
    mode: Option<String>,
    sources: Option<Vec<String>>,
) -> Result<RecognizeResult, String> {
    // 若有旧会话先终止
    recognize_stop();
    let gen = SESSION_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = ACTIVE_STOP.lock() {
        *guard = Some(stop.clone());
    }

    let capture_mode = CaptureMode::from_str(mode.as_deref().unwrap_or("loopback"));
    let enabled_sources = sources.unwrap_or_else(|| {
        vec!["netease".into(), "qq".into(), "kugou".into()]
    });
    let task_app = app.clone();

    super::blocking(move || {
        let res = run_recognize_session(&task_app, gen, stop.clone(), capture_mode, &enabled_sources);
        if let Ok(mut guard) = ACTIVE_STOP.lock() {
            if guard.as_ref().is_some_and(|f| Arc::ptr_eq(f, &stop)) {
                *guard = None;
            }
        }
        res
    })
    .await
}

fn run_recognize_session(
    app: &AppHandle,
    gen: u64,
    stop: Arc<AtomicBool>,
    mode: CaptureMode,
    sources: &[String],
) -> Result<RecognizeResult, String> {
    let state = app.state::<AppState>();
    let netease_cookie = crate::credentials::get("netease_music_u");

    // 后台渐进式识别通道（网易云 AFP 主引擎）：
    // 3.5s / 6.5s / 9.5s 渐进探测，命中即刻停止采集（最快 ~3.5 秒出结果）；
    // 整个会话最多在 9.5s 或结束兜底触发 1 次 Shazam，彻底杜绝高频 429 限流。
    let matched: Arc<Mutex<Option<RecognizeHit>>> = Arc::new(Mutex::new(None));
    let probe_busy = Arc::new(AtomicBool::new(false));
    let shazam_tried = Arc::new(AtomicBool::new(false));
    let mut next_probe_samples: usize = 16_000 * 3 + 8_000; // 3.5s（对应网易云 3s/4s 档位）
    let mut probe_round: u32 = 0;
    let mut last_probe_err: Option<String> = None;
    let probe_err_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let max_duration = Duration::from_secs(12);
    let mut peak_active_ms = 0u64;

    let pcm = recognize::capture_stream(
        mode,
        max_duration,
        stop.clone(),
        |tick| {
            peak_active_ms = tick.active_ms;
            if SESSION_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let phase = if probe_busy.load(Ordering::Acquire) {
                "identifying"
            } else {
                "listening"
            };
            let _ = app.emit_to(
                "main",
                "recognize://tick",
                json!({
                    "phase": phase,
                    "level": tick.level,
                    "elapsedMs": tick.elapsed_ms,
                    "activeMs": tick.active_ms,
                    "hasSignal": tick.has_signal,
                }),
            );
        },
        |samples| {
            if matched.lock().unwrap().is_some() {
                return true;
            }
            if samples.len() >= next_probe_samples
                && !probe_busy.swap(true, Ordering::AcqRel)
            {
                probe_round += 1;
                next_probe_samples += 16_000 * 3; // 3.5s -> 6.5s -> 9.5s
                // 仅在第 3 轮（9.5s，网易云仍未命中时）才允许触发一次 Shazam 兜底
                let allow_shazam = probe_round >= 3 && !shazam_tried.swap(true, Ordering::AcqRel);
                let snapshot = samples.to_vec();
                let m_clone = matched.clone();
                let b_clone = probe_busy.clone();
                let e_clone = probe_err_slot.clone();
                std::thread::spawn(move || {
                    match recognize::recognize_pcm_16k(&snapshot, allow_shazam) {
                        Ok(Some(hit)) => {
                            *m_clone.lock().unwrap() = Some(hit);
                        }
                        Ok(None) => {}
                        Err(err) => {
                            *e_clone.lock().unwrap() = Some(err);
                        }
                    }
                    b_clone.store(false, Ordering::Release);
                });
            }
            false
        },
    )?;

    // 若用户主动取消或已启动新会话，立即结束，避免旧会话覆盖新会话或浪费三源请求
    if SESSION_GEN.load(Ordering::SeqCst) != gen
        || (stop.load(Ordering::Acquire) && matched.lock().unwrap().is_none())
    {
        return Err(crate::i18n::pick("已取消识曲", "Recognition cancelled").into());
    }

    // 等待在途提前探针结束（最多 2.5 秒），看是否已命中
    let wait_deadline = std::time::Instant::now() + Duration::from_millis(2500);
    while probe_busy.load(Ordering::Acquire) && std::time::Instant::now() < wait_deadline {
        if matched.lock().unwrap().is_some() || stop.load(Ordering::Acquire) {
            break;
        }
        std::thread::sleep(Duration::from_millis(30));
    }

    let mut final_hit = matched.lock().unwrap().take();
    if let Ok(mut e) = probe_err_slot.lock() {
        last_probe_err = e.take();
    }

    let captured_ms = ((pcm.len() as u64) * 1000) / (recognize::shazam::TARGET_SAMPLE_RATE as u64);

    if final_hit.is_none() {
        if pcm.len() < 16_000 * 2 || peak_active_ms < 800 {
            return Err(match mode {
                CaptureMode::Loopback => crate::i18n::pick(
                    "未检测到本机播放声音，请先播放歌曲再点击识曲",
                    "No system playback audio detected. Play a song on this PC and try again.",
                ),
                CaptureMode::Mic => crate::i18n::pick(
                    "未采集到清晰声音，请靠近音源或检查麦克风权限",
                    "No clear microphone audio detected. Move closer to the music or check mic access.",
                ),
            }
            .into());
        }
        if SESSION_GEN.load(Ordering::SeqCst) != gen || stop.load(Ordering::Acquire) {
            return Err(crate::i18n::pick("已取消识曲", "Recognition cancelled").into());
        }
        let _ = app.emit_to(
            "main",
            "recognize://tick",
            json!({
                "phase": "identifying",
                "level": 0.0,
                "elapsedMs": captured_ms,
                "activeMs": peak_active_ms,
                "hasSignal": true,
            }),
        );
        // 最终尝试：用完整 12 秒音频跑网易云 AFP；若本次会话尚未用过 Shazam，再允许一次 Shazam 兜底
        let allow_shazam = !shazam_tried.swap(true, Ordering::AcqRel);
        match recognize::recognize_pcm_16k(&pcm, allow_shazam) {
            Ok(Some(hit)) => final_hit = Some(hit),
            Ok(None) => {}
            Err(e) => last_probe_err = Some(e),
        }
        // 若完整 12 秒仍未命中且片段较长，补试最后 6 秒（官方 6s 黄金窗口，避开前奏静音或切歌过渡）
        if final_hit.is_none() && pcm.len() > 16_000 * 7 {
            let tail_6s = &pcm[pcm.len() - 16_000 * 6..];
            if let Ok(Some(hit)) = recognize::recognize_pcm_16k(tail_6s, false) {
                final_hit = Some(hit);
            }
        }
    }

    let hit = match final_hit {
        Some(h) => h,
        None => {
            if let Some(err) = last_probe_err {
                return Err(err);
            }
            return Err(crate::i18n::pick(
                "未能识别当前片段，建议换到副歌或人声较清晰的段落再试",
                "Could not identify this clip. Try again during a clearer chorus or vocal section.",
            )
            .into());
        }
    };

    if SESSION_GEN.load(Ordering::SeqCst) != gen || stop.load(Ordering::Acquire) {
        return Err(crate::i18n::pick("已取消识曲", "Recognition cancelled").into());
    }

    // 推送“已识别，正在匹配三源”事件，让用户立刻看到歌名/封面，体验丝滑
    let _ = app.emit_to(
        "main",
        "recognize://tick",
        json!({
            "phase": "matching",
            "level": 0.0,
            "elapsedMs": captured_ms,
            "activeMs": peak_active_ms,
            "hasSignal": true,
            "recognized": hit.meta,
        }),
    );

    let _ = state;
    let (netease, qq, kugou) = recognize::match_sources(
        &hit.meta,
        hit.direct_netease.as_ref(),
        sources,
        netease_cookie.as_deref(),
    );

    if SESSION_GEN.load(Ordering::SeqCst) != gen || stop.load(Ordering::Acquire) {
        return Err(crate::i18n::pick("已取消识曲", "Recognition cancelled").into());
    }

    Ok(RecognizeResult {
        recognized: hit.meta,
        netease,
        qq,
        kugou,
        captured_ms,
    })
}
