use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tauri::{AppHandle, Manager};

use crate::engine::TrackInfo;

pub enum SmtcMsg {
    Update {
        info: Option<TrackInfo>,
        playing: bool,
        pos_ms: u64,
    },
    /// 仅刷新系统浮窗播放进度（播放中由 monitor 周期发送，不重复设置元数据）
    Position { playing: bool, pos_ms: u64 },
    /// 远程封面后台下载完成：用最后一次曲目状态重刷元数据（带封面）
    RefreshCover,
}

/// 启动系统媒体控制线程（Windows=SMTC，Linux=MPRIS/D-Bus），返回消息发送端
pub fn spawn(app: AppHandle) -> Sender<SmtcMsg> {
    let (tx, rx) = channel::<SmtcMsg>();
    let run_tx = tx.clone();
    std::thread::spawn(move || run(app, rx, run_tx));
    tx
}

fn run(app: AppHandle, rx: Receiver<SmtcMsg>, tx: Sender<SmtcMsg>) {
    // hwnd 仅 Windows SMTC 需要（souvlaki 在非 Windows 平台忽略该字段）
    #[cfg(windows)]
    let hwnd = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as *mut std::ffi::c_void);
    #[cfg(not(windows))]
    let hwnd: Option<*mut std::ffi::c_void> = None;

    let ev_app = app.clone();
    let handler = move |ev: MediaControlEvent| {
        let (action, value) = match ev {
            MediaControlEvent::Play => ("play", None),
            MediaControlEvent::Pause => ("pause", None),
            MediaControlEvent::Toggle => ("toggle", None),
            MediaControlEvent::Next => ("next", None),
            MediaControlEvent::Previous => ("prev", None),
            MediaControlEvent::Stop => ("stop", None),
            MediaControlEvent::Seek(dir) => (
                if matches!(dir, SeekDirection::Forward) {
                    "seek_fwd"
                } else {
                    "seek_back"
                },
                None,
            ),
            MediaControlEvent::SeekBy(dir, _) => (
                if matches!(dir, SeekDirection::Forward) {
                    "seek_fwd"
                } else {
                    "seek_back"
                },
                None,
            ),
            MediaControlEvent::SetPosition(p) => ("set_pos", Some(p.0.as_millis() as f64)),
            MediaControlEvent::Raise => ("show", None),
            _ => return,
        };
        // 统一走 media_control：WebView 挂起（托盘隐藏）时先唤醒再转发
        crate::tray::media_control(&ev_app, action, value);
    };

    let config = PlatformConfig {
        dbus_name: "rustmusic",
        display_name: "RustMusic",
        hwnd,
    };

    let mut controls = match MediaControls::new(config) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("SMTC 初始化失败: {e:?}");
            return;
        }
    };
    if let Err(e) = controls.attach(handler) {
        eprintln!("SMTC 事件挂载失败: {e:?}");
        return;
    }
    let _ = controls.set_playback(MediaPlayback::Stopped);

    let mut has_track = false;
    // 最后一次曲目状态：RefreshCover（封面异步下载完成）重刷元数据时用
    let mut last_update: Option<(TrackInfo, bool, u64)> = None;
    for msg in rx {
        match msg {
            SmtcMsg::Update {
                info,
                playing,
                pos_ms,
            } => {
                has_track = info.is_some();
                match info {
                    Some(i) => {
                        last_update = Some((i.clone(), playing, pos_ms));
                        set_track(
                            &mut controls,
                            &i,
                            playing,
                            pos_ms,
                            cover_uri(&i.cover, &app, tx.clone()).as_deref(),
                        );
                    }
                    None => {
                        last_update = None;
                        let _ = controls.set_playback(MediaPlayback::Stopped);
                    }
                }
            }
            SmtcMsg::RefreshCover => {
                // 封面此刻应已入缓存：重发最后一次元数据，系统浮窗补上封面
                if let Some((i, playing, pos_ms)) = &last_update {
                    set_track(
                        &mut controls,
                        i,
                        *playing,
                        *pos_ms,
                        cover_uri(&i.cover, &app, tx.clone()).as_deref(),
                    );
                }
            }
            SmtcMsg::Position { playing, pos_ms } => {
                // 同步更新 last_update 的播放态与进度，避免异步 RefreshCover 回填封面时把进度弹回旧值
                if let Some((_, ref mut p, ref mut pos)) = last_update {
                    *p = playing;
                    *pos = pos_ms;
                }
                // 系统媒体浮窗（SMTC）不会自行走表，播放中需周期刷新进度
                if has_track {
                    let pos = MediaPosition(Duration::from_millis(pos_ms));
                    let _ = controls.set_playback(if playing {
                        MediaPlayback::Playing {
                            progress: Some(pos),
                        }
                    } else {
                        MediaPlayback::Paused {
                            progress: Some(pos),
                        }
                    });
                }
            }
        }
    }
}

/// 设置一次完整的系统浮窗元数据 + 播放状态
fn set_track(
    controls: &mut MediaControls,
    i: &TrackInfo,
    playing: bool,
    pos_ms: u64,
    cover: Option<&str>,
) {
    let _ = controls.set_metadata(MediaMetadata {
        title: Some(&i.title),
        artist: Some(&i.artist),
        album: Some(&i.album),
        duration: Some(Duration::from_millis(i.duration_ms)),
        cover_url: cover,
    });
    let pos = MediaPosition(Duration::from_millis(pos_ms));
    let _ = controls.set_playback(if playing {
        MediaPlayback::Playing {
            progress: Some(pos),
        }
    } else {
        MediaPlayback::Paused {
            progress: Some(pos),
        }
    });
}

/// 已解析的远程封面缓存（url → 本地文件；仅缓存成功结果，瞬态网络失败不永久锁定）
fn cover_cache() -> &'static Mutex<HashMap<String, std::path::PathBuf>> {
    static C: OnceLock<Mutex<HashMap<String, std::path::PathBuf>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 清理 SMTC 内存封面缓存（用户点击"清空缓存"时同步调用）
pub fn clear_cover_cache() {
    if let Ok(mut c) = cover_cache().lock() {
        c.clear();
    }
}

/// 下载中的封面 URL 集合（去重，防止同一封面起多个下载线程）
fn cover_inflight() -> &'static Mutex<HashSet<String>> {
    static S: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashSet::new()))
}

fn cover_cache_key(url: &str) -> String {
    if !url.contains("/rest/getCoverArt") {
        return url.to_string();
    }
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let mut kept: Vec<&str> = query
        .split('&')
        .filter(|kv| !kv.starts_with("s=") && !kv.starts_with("t="))
        .collect();
    kept.sort_unstable();
    format!("{base}?{}", kept.join("&"))
}

/// 下载远程封面到本地缓存目录，返回落盘路径
fn download_cover(p: &str, app: &AppHandle) -> Option<std::path::PathBuf> {
    let st = app.try_state::<crate::AppState>()?;
    let dir = st.app_data.join("covers").join("smtc");
    let _ = std::fs::create_dir_all(&dir);
    let mut h = std::collections::hash_map::DefaultHasher::new();
    cover_cache_key(p).hash(&mut h);
    let ext = if p.to_lowercase().contains(".png") {
        "png"
    } else {
        "jpg"
    };
    let dest = dir.join(format!("{:016x}.{ext}", h.finish()));
    let missing = !dest.exists() || dest.metadata().map(|m| m.len() == 0).unwrap_or(true);
    if missing {
        let resolved_url = if let Some(cover_id) = p.strip_prefix("nd-cover://") {
            let (server, username) = {
                let conn = st.db.lock();
                (
                    crate::db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
                    crate::db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
                )
            };
            if server.is_empty() {
                return None;
            }
            crate::navidrome::resolve_cover_url(&server, &username, cover_id).ok()?
        } else {
            p.to_string()
        };
        let is_nd = p.starts_with("nd-cover://") || resolved_url.contains("/rest/getCoverArt");
        let resp = if is_nd {
            crate::net::call_direct_then_proxy(
                &resolved_url,
                Duration::from_secs(10),
                |agent| {
                    agent
                        .get(&resolved_url)
                        .set("User-Agent", "Mozilla/5.0")
                        .timeout(Duration::from_secs(10))
                        .call()
                },
            )
            .ok()?
        } else {
            let mut req = crate::net::shared_agent()
                .get(&resolved_url)
                .set("User-Agent", "Mozilla/5.0")
                .timeout(Duration::from_secs(10));
            if resolved_url.contains("hdslb.com") || resolved_url.contains("bilibili.com") {
                req = req.set("Referer", "https://www.bilibili.com/");
            } else if resolved_url.contains("gtimg.cn") || resolved_url.contains("qq.com") {
                req = req.set("Referer", "https://y.qq.com/");
            }
            req.call().ok()?
        };
        let mut data = Vec::new();
        resp.into_reader()
            .take(2 * 1024 * 1024)
            .read_to_end(&mut data)
            .ok()?;
        if data.is_empty() {
            return None;
        }
        std::fs::write(&dest, data).ok()?;
    }
    Some(dest)
}

fn cover_uri(p: &str, app: &AppHandle, refresh: Sender<SmtcMsg>) -> Option<String> {
    if p.is_empty() {
        return None;
    }
    let is_remote =
        p.starts_with("http://") || p.starts_with("https://") || p.starts_with("nd-cover://");
    if !is_remote {
        if !std::path::Path::new(p).exists() {
            return None;
        }
        return Some(file_uri(p));
    }
    // 远程封面：SMTC 线程内绝不联网（首次在线曲目会阻塞本线程最长 ~15s，
    // 期间进度刷新与媒体键事件全部卡死）。缓存命中直接用；未命中交给
    // 后台线程下载，完成后发 RefreshCover 重刷元数据补上封面
    let cache_key = cover_cache_key(p);
    if let Some(hit) = cover_cache().lock().unwrap().get(&cache_key) {
        if hit.exists() {
            return hit.to_str().map(file_uri);
        }
    }
    if cover_inflight().lock().unwrap().insert(cache_key.clone()) {
        let url = p.to_string();
        let bg_app = app.clone();
        std::thread::spawn(move || {
            let dest = download_cover(&url, &bg_app);
            if let Some(path) = dest {
                let mut cache = cover_cache().lock().unwrap();
                if cache.len() >= 512 {
                    cache.clear();
                }
                cache.insert(cache_key.clone(), path);
                drop(cache);
                cover_inflight().lock().unwrap().remove(&cache_key);
                let _ = refresh.send(SmtcMsg::RefreshCover);
            } else {
                cover_inflight().lock().unwrap().remove(&cache_key);
            }
        });
    }
    None
}

/// 本地路径 → file:// URI（% 必须编码：路径含 "100% Rock" 之类时
/// 不编码会让 SMTC 的 URI 解析直接失败）
fn file_uri(p: &str) -> String {
    let norm = p.replace('\\', "/");
    format!("file:///{}", utf8_percent_encode(&norm, FRAGMENT))
}

const FRAGMENT: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'<')
    .add(b'>')
    .add(b'`')
    .add(b'#')
    .add(b'%')
    .add(b'?')
    .add(b'{')
    .add(b'}');
