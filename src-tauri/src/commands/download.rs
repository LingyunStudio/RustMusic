//! 在线歌曲收藏 / 下载到本地（写标签入库）/ 我喜欢与最近播放在线条目

use serde_json::json;
use std::io::{Read, Write};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;

use crate::AppState;

use super::kugou::kg_prepare;
use super::netease::netease_cookie;
use super::qq::qq_with_auto_refresh;
// ---------- 在线歌曲收藏到本地 / 歌单导入 ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSaveReq {
    pub kind: String, // netease | qq | kugou
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub cover_url: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub media_mid: String,
    /// 酷狗专辑音频 ID（v5 取链必需；media_mid 列只在存档行有值）
    #[serde(default)]
    pub album_audio_id: u64,
    /// 酷狗各档质量 hash（搜索/榜单行自带；最近播放等存档行可缺省，
    /// 缺省时按标题反查补齐）——下载音质 HQ/无损必需
    #[serde(default)]
    pub hq_hash: String,
    #[serde(default)]
    pub sq_hash: String,
    #[serde(default)]
    pub super_hash: String,
    /// 可选保存子目录（歌单批量下载自动建子目录时传入；仅允许单级安全目录名）
    #[serde(default)]
    pub sub_dir: Option<String>,
}

fn save_dir(state: &State<AppState>) -> std::path::PathBuf {
    let conn = state.db.lock();
    let custom = db::get_setting(&conn, "save_dir").unwrap_or_default();
    if custom.is_empty() {
        state.app_data.join("下载音乐")
    } else {
        std::path::PathBuf::from(custom)
    }
}

fn sanitize_filename(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .trim_matches(|c: char| c.is_whitespace() || c == '.')
        .to_string()
}

fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.trim().to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or(&upper);
    matches!(
        stem,
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// 歌单名清洗为合法的单级子目录名（去非法字符、折叠连续空白、限长、规避 Windows 保留设备名）
fn sanitize_dir_name(raw: &str) -> String {
    let cleaned = sanitize_filename(raw);
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name: String = collapsed.chars().take(80).collect();
    name = name
        .trim_matches(|c: char| c.is_whitespace() || c == '.')
        .to_string();
    if name.is_empty() {
        name = crate::i18n::pick("未命名歌单", "Untitled Playlist").to_string();
    }
    if is_windows_reserved_name(&name) {
        name.push('_');
    }
    name
}

/// 校验前端传入的 `sub_dir` 仅为安全单级相对目录名，严防路径穿越
fn validate_sub_dir(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.chars().any(|c| c.is_control())
        || is_windows_reserved_name(trimmed)
    {
        return Err(crate::i18n::pick("无效的下载子目录名称", "Invalid download subfolder name").into());
    }
    Ok(trimmed.to_string())
}

/// 在下载根目录下为歌单原子分配不重名的子目录：
/// 若 `歌单名` 已存在（Windows 大小写不敏感），依次顺延为 `歌单名 (2)`、`歌单名 (3)`…
fn allocate_unique_subdir(
    base: &std::path::Path,
    playlist_name: &str,
) -> Result<(String, std::path::PathBuf), String> {
    std::fs::create_dir_all(base).map_err(|e| {
        crate::i18n::pick(
            format!("创建下载目录失败: {e}"),
            format!("Failed to create download folder: {e}"),
        )
    })?;
    let stem = sanitize_dir_name(playlist_name);

    // 预扫描现有同级目录名，辅助大小写不敏感判重；真正落盘用 create_dir 原子排重
    let existing: std::collections::HashSet<String> = std::fs::read_dir(base)
        .ok()
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .map(|s| {
                    if cfg!(windows) {
                        s.to_lowercase()
                    } else {
                        s
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    for idx in 1u32..=999 {
        let candidate = if idx == 1 {
            stem.clone()
        } else {
            format!("{stem} ({idx})")
        };
        let key = if cfg!(windows) {
            candidate.to_lowercase()
        } else {
            candidate.clone()
        };
        let target = base.join(&candidate);
        if existing.contains(&key) || target.exists() {
            continue;
        }
        match std::fs::create_dir(&target) {
            Ok(()) => return Ok((candidate, target)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(crate::i18n::pick(
                    format!("创建歌单下载子目录失败: {e}"),
                    format!("Failed to create playlist download subfolder: {e}"),
                ))
            }
        }
    }
    Err(crate::i18n::pick(
        "同名下载子目录数量过多，请先清理下载目录",
        "Too many duplicate download subfolders; please clean up the download folder",
    )
    .into())
}

/// 为歌单批量下载准备唯一子目录（同名歌单自动顺延编号），返回子目录名与完整路径
#[tauri::command]
pub async fn prepare_playlist_download_dir(
    state: State<'_, AppState>,
    name: String,
) -> Result<serde_json::Value, String> {
    let base = save_dir(&state);
    let (sub_dir, full_path) = allocate_unique_subdir(&base, &name)?;
    Ok(json!({
        "subDir": sub_dir,
        "fullPath": crate::library::norm_path(&full_path),
    }))
}

/// 批量下载取消或全部失败时清理空子目录（remove_dir 仅在目录完全为空时删除，非空静默保留）
#[tauri::command]
pub async fn cleanup_empty_download_subdir(
    state: State<'_, AppState>,
    sub_dir: String,
) -> Result<(), String> {
    let safe = validate_sub_dir(&sub_dir)?;
    let target = save_dir(&state).join(safe);
    let _ = std::fs::remove_dir(target);
    Ok(())
}

/// 收藏在线歌曲到“我喜欢”（轻量引用，不下载；播放时按权益取链接）
#[tauri::command]
pub async fn like_online(
    state: State<'_, AppState>,
    kind: String,
    rid: String,
    title: String,
    artist: Option<String>,
    album: Option<String>,
    cover: Option<String>,
    duration_ms: Option<i64>,
    media_mid: Option<String>,
    vip: Option<bool>,
    like: Option<bool>,
) -> Result<(), String> {
    let conn = state.db.lock();
    let like = like.unwrap_or(true);
    if like {
        db::upsert_online_track(
            &conn,
            &kind,
            &rid,
            &title,
            &artist.unwrap_or_default(),
            &album.unwrap_or_default(),
            &cover.unwrap_or_default(),
            duration_ms.unwrap_or(0),
            &media_mid.unwrap_or_default(),
            vip.unwrap_or(false),
        );
        db::like_online_track(&conn, &kind, &rid);
    } else {
        db::unlike_online_track(&conn, &kind, &rid);
    }
    Ok(())
}

/// 下载在线歌曲到保存目录（写标签入库，资料库可见）
#[tauri::command]
pub async fn download_online(
    app: AppHandle,
    req: OnlineSaveReq,
) -> Result<serde_json::Value, String> {
    let task_app = app.clone();
    super::blocking(move || download_online_task(&task_app, req)).await
}

/// 正在下载的目标路径集合：同名并发下载会交错写坏同一个文件
fn downloading_set() -> &'static std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>> {
    static S: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>>> =
        std::sync::OnceLock::new();
    S.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}
/// 单文件下载上限：防异常响应把磁盘写爆（24bit/192kHz 臻品母带单曲可达 180~250MB，放宽至 512MB）
const MAX_DOWNLOAD: u64 = 512 * 1024 * 1024;

/// 同步任务体：取链 + 分块下载 + 封面拉取 + 标签写入全是阻塞 IO，
/// 整体放专用线程池执行（大文件可能持续数分钟，绝不能占用异步 worker）
fn download_online_task(app: &AppHandle, req: OnlineSaveReq) -> Result<serde_json::Value, String> {
    let state = app.state::<AppState>();
    let title = req.title.trim().to_string();
    if title.is_empty() {
        return Err(crate::i18n::pick("歌曲标题为空", "Track title is empty").into());
    }

    // 1) 按当前音源设置的音质取播放/下载链接（此前误读全局旧 key "quality"，忽略了分平台音质设置）
    let quality = {
        let conn = state.db.lock();
        let q = super::source_quality(&conn, &req.kind);
        super::resolve_quality(&req.kind, &q)
    };
    // 第三个元素 = 实际拿到的音质档位（下载完成提示展示，
    // 用户能直接看到“选了臻品母带/Hi-Res 实际下到哪一档”）
    let (url, ext, q_label) = match req.kind.as_str() {
        "netease" => {
            let id: i64 = req
                .id
                .parse()
                .map_err(|_| crate::i18n::pick("网易云歌曲 ID 无效", "Invalid NetEase track ID").to_string())?;
            let music_u = netease_cookie(&state);
            let (u, br, ext, delivered_level) =
                crate::netease::song_url(id, music_u.as_deref(), &quality)?
                    .ok_or_else(|| crate::i18n::pick("该歌曲暂无可播放链接", "No playable stream URL for this track"))?;
            let label = super::netease::netease_level_label(&delivered_level)
                .map(|s| s.to_string())
                .unwrap_or_else(|| super::quality_tag(&ext, br));
            (u, ext, Some(label))
        }
        "qq" => {
            let (u, ext, label) = qq_with_auto_refresh(app, |musicid, musickey| {
                crate::qq::song_url(&req.id, &req.media_mid, musicid, musickey, &quality, true)
            })?;
            (u, ext, Some(label.to_string()))
        }
        "kugou" => {
            let (token, userid) = kg_prepare(&state);
            let before_dfid = crate::kugou::current_dfid();
            // 搜索行带 albumAudioId；存档行的 media_mid 列也存了它
            let album_audio_id = if req.album_audio_id > 0 {
                req.album_audio_id
            } else {
                req.media_mid.parse().unwrap_or(0)
            };
            // song_url 内部在已登录时按精确 hash 调 privilege_hashes 补齐高档位 hash；
            // 未登录或缺失时再回退前端自带值
            let url_res = crate::kugou::song_url(
                &req.id,
                album_audio_id,
                0,
                &req.hq_hash,
                &req.sq_hash,
                &req.super_hash,
                true,
                &token,
                &userid,
                &quality,
            );
            let after_dfid = crate::kugou::current_dfid();
            if !after_dfid.is_empty() && after_dfid != before_dfid {
                let after_mid = crate::kugou::current_mid();
                let conn = state.db.lock();
                db::set_setting(&conn, "kg_mid", &after_mid);
                db::set_setting(&conn, "kg_dfid", &after_dfid);
            }
            let (u, ext, label) = url_res?;
            (u, ext, Some(label.to_string()))
        }
        "bilibili" => {
            // rid = "BVxxx-cid"；存为 .m4a（内容是 fragmented MP4，symphonia 可解）。
            // 登录态取流：会员内容与更高音质
            let (bvid, cid) = crate::bilibili::parse_rid(&req.id)?;
            let c = super::bilibili::bili_cookies_opt(&state);
            let (u, _q) = crate::bilibili::audio_stream(&bvid, cid, c.as_ref())?;
            (u, "m4a".to_string(), None)
        }
        "navidrome" => {
            let conn = state.db.lock();
            let server = db::get_setting(&conn, "navidrome_server").unwrap_or_default();
            let username = db::get_setting(&conn, "navidrome_username").unwrap_or_default();
            drop(conn);
            if server.is_empty() {
                return Err(crate::i18n::pick(
                    "尚未连接 Navidrome 服务器",
                    "Not connected to a Navidrome server",
                )
                .into());
            }
            let url = crate::navidrome::stream_url(&server, &username, &req.id)?;
            // Navidrome /rest/stream 路径本身不含扩展名，下载阶段根据响应头/文件头魔数自动识别真实格式
            (url, "auto".to_string(), None)
        }
        _ => return Err(crate::i18n::pick("未知音源类型", "Unknown audio source type").into()),
    };

    // 2) 下载到保存目录（可选落入歌单子目录）：先写 .part 临时文件，成功后原子改名——
    //    直接 create 目标文件会在网络中断时把已有完好文件截断损毁
    let base_dir = save_dir(&state);
    let dir = match req.sub_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(sd) => base_dir.join(validate_sub_dir(sd)?),
        None => base_dir.clone(),
    };
    std::fs::create_dir_all(&dir).map_err(|e| {
        crate::i18n::pick(
            format!("创建保存目录失败: {e}"),
            format!("Failed to create download folder: {e}"),
        )
    })?;
    let artist = sanitize_filename(&req.artist);
    let clean_title = sanitize_filename(&title);
    let raw_stem = format!(
        "{} - {}",
        if artist.is_empty() {
            "Unknown"
        } else {
            &artist
        },
        if clean_title.is_empty() {
            "Untitled"
        } else {
            &clean_title
        },
    );
    // 限长 100 字符防止 Windows MAX_PATH (260) 溢出
    let stem: String = raw_stem
        .chars()
        .take(100)
        .collect::<String>()
        .trim_end_matches(|c: char| c.is_whitespace() || c == '.')
        .to_string();
    let stem = if stem.is_empty() {
        "Untitled".to_string()
    } else {
        stem
    };
    // 扩展名白名单校验：防止上游异常 URL 混入路径分隔符导致目录穿越或写入失败
    let safe_ext = if ext == "auto" {
        "auto".to_string()
    } else {
        let low = ext.trim().to_ascii_lowercase();
        if matches!(
            low.as_str(),
            "mp3" | "flac" | "m4a" | "wav" | "ogg" | "aac" | "opus" | "alac" | "aiff" | "wma"
        ) {
            low
        } else {
            "mp3".to_string()
        }
    };
    let initial_name = if safe_ext == "auto" {
        format!("{stem}.bin")
    } else {
        format!("{stem}.{safe_ext}")
    };
    let dest = dir.join(&initial_name);
    if safe_ext != "auto" && dest.exists() {
        return Err(crate::i18n::pick(
            format!("保存目录已存在同名文件：{initial_name}（如需重新下载请先删除旧文件）"),
            format!("File already exists: {initial_name} (delete it first to re-download)"),
        ));
    }
    // 同名并发下载登记：两个线程交错写同一文件必然产出损坏数据。
    // 键按小写归一：Windows 文件系统大小写不敏感，"A - B.mp3" 与
    // "a - b.mp3" 是同一个物理文件
    let reg_key = std::path::PathBuf::from(dest.to_string_lossy().to_lowercase());
    {
        let mut dl = downloading_set().lock().unwrap();
        if dl.contains(&reg_key) {
            return Err(crate::i18n::pick(
                "该歌曲正在下载中",
                "This track is already downloading",
            )
            .into());
        }
        dl.insert(reg_key.clone());
    }
    // 任何退出路径都必须解除登记并清理半成品 .part
    struct Guard(std::path::PathBuf);
    impl Drop for Guard {
        fn drop(&mut self) {
            downloading_set().lock().unwrap().remove(&self.0);
        }
    }
    let _guard = Guard(reg_key);
    let part = dest.with_file_name(format!("{initial_name}.part"));
    let result = download_to_dest(
        app,
        &state,
        &req,
        &url,
        &title,
        &base_dir,
        &dest,
        &part,
        ext == "auto",
    );
    match result {
        Ok(final_name) => Ok(serde_json::json!({ "name": final_name, "quality": q_label })),
        Err(e) => {
            // 失败清掉半成品 .part，避免下次扫描把坏文件吸收入库
            let _ = std::fs::remove_file(&part);
            Err(e)
        }
    }
}

/// 根据音频文件头魔数嗅探真实容器扩展名（用于 Navidrome /rest/stream 等无后缀直链）
fn sniff_audio_ext(path: &std::path::Path) -> &'static str {
    let Ok(mut f) = std::fs::File::open(path) else {
        return "mp3";
    };
    let mut head = [0u8; 12];
    let n = f.read(&mut head).unwrap_or(0);
    if n >= 4 && &head[0..4] == b"fLaC" {
        return "flac";
    }
    if n >= 8 && &head[4..8] == b"ftyp" {
        return "m4a";
    }
    if n >= 4 && &head[0..4] == b"OggS" {
        return "ogg";
    }
    if n >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WAVE" {
        return "wav";
    }
    "mp3"
}

#[allow(clippy::too_many_arguments)]
fn download_to_dest(
    app: &AppHandle,
    state: &tauri::State<AppState>,
    req: &OnlineSaveReq,
    url: &str,
    title: &str,
    base_dir: &std::path::Path,
    dest: &std::path::Path,
    part: &std::path::Path,
    auto_ext: bool,
) -> Result<String, String> {
    let mut file = std::fs::File::create(part).map_err(|e| {
        crate::i18n::pick(
            format!("创建缓存文件失败: {e}"),
            format!("Failed to create temp file: {e}"),
        )
    })?;
    let (total, reader) = http_get_for(&req.kind, url)?;
    let mut reader = reader.take(MAX_DOWNLOAD);
    let mut buf = [0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let mut emitted = false;
    // 分块读取并回报进度（download://progress 驱动进度条；无 content-length 时 pct 为 0）
    let dl = (|| -> Result<(), String> {
        loop {
            let n = reader.read(&mut buf).map_err(|e| {
                crate::i18n::pick(
                    format!("下载失败: {e}"),
                    format!("Download failed: {e}"),
                )
            })?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| {
                crate::i18n::pick(
                    format!("写入文件失败: {e}"),
                    format!("Failed to write file: {e}"),
                )
            })?;
            received += n as u64;
            if last_emit.elapsed() >= std::time::Duration::from_millis(300) {
                last_emit = std::time::Instant::now();
                emitted = true;
                let pct = if total > 0 {
                    ((received as f64 / total as f64) * 100.0) as u64
                } else {
                    0
                };
                let suspended = app
                    .try_state::<AppState>()
                    .is_some_and(|s| s.webview_suspended.load(std::sync::atomic::Ordering::Relaxed));
                if !suspended {
                    let _ = app.emit_to(
                        "main",
                        "download://progress",
                        json!({ "url": &title, "received": received, "total": total, "pct": pct.min(99), "done": false, "manual": true }),
                    );
                }
            }
        }
        Ok(())
    })();
    drop(file);
    if let Err(e) = dl {
        // 已发过进度则先清掉进度条；错误提示由命令返回值统一 toast，避免重复弹窗
        if emitted {
            let _ = app.emit_to(
                "main",
                "download://progress",
                json!({ "url": &title, "done": true, "manual": true }),
            );
        }
        return Err(e);
    }
    let finish_err = |msg: String| -> Result<String, String> {
        if emitted {
            let _ = app.emit_to(
                "main",
                "download://progress",
                json!({ "url": &title, "done": true, "manual": true }),
            );
        }
        Err(msg)
    };
    // 完整性校验：长度不符（连接中途断开被当成 EOF、超上限被截断）不能当成功
    if total > 0 && received != total {
        return finish_err(crate::i18n::pick(
            format!("下载不完整（{received}/{total} 字节），已放弃"),
            format!("Incomplete download ({received}/{total} bytes), aborted"),
        ));
    }
    if received == MAX_DOWNLOAD && (total == 0 || total > received) {
        return finish_err(
            crate::i18n::pick(
                "文件超过 512MB 下载上限，已放弃",
                "File exceeds 512 MB download limit, aborted",
            )
            .into(),
        );
    }
    let final_dest = if auto_ext {
        let detected = sniff_audio_ext(part);
        let d = dest.with_extension(detected);
        if d.exists() {
            let fname = d
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            return finish_err(crate::i18n::pick(
                format!("保存目录已存在同名文件：{fname}（如需重新下载请先删除旧文件）"),
                format!("File already exists: {fname} (delete it first to re-download)"),
            ));
        }
        d
    } else {
        dest.to_path_buf()
    };
    if let Err(e) = std::fs::rename(part, &final_dest) {
        return finish_err(crate::i18n::pick(
            format!("保存文件失败: {e}"),
            format!("Failed to save file: {e}"),
        ));
    }
    let _ = app.emit_to(
        "main",
        "download://progress",
        json!({ "url": &title, "received": received, "total": if total == 0 { received } else { total }, "pct": 100, "done": true, "manual": true }),
    );

    // 3) 取歌词并写标签（失败静默）。B 站缓存是 fragmented MP4：
    //    lofty 无法安全写标签（可能损坏流），跳过——标题/时长由入库元数据兜底
    let lyrics = match req.kind.as_str() {
        "netease" => crate::netease::lyric(
            req.id.parse::<i64>().unwrap_or(0),
            netease_cookie(state).as_deref(),
        )
        .ok()
        .flatten()
        .map(|t| t.lrc),
        "qq" => crate::qq::lyric(&req.id).ok().flatten().map(|lt| lt.lrc),
        "kugou" => crate::kugou::lyric(&req.id).ok().flatten().map(|kl| kl.lrc),
        _ => None,
    };
    if req.kind != "bilibili" {
        let resolved_cover = if req.cover_url.starts_with("nd-cover://") {
            super::app::resolve_cover_url_if_nd(state, &req.cover_url).unwrap_or_default()
        } else {
            req.cover_url.clone()
        };
        write_tags(
            &final_dest,
            title,
            &req.artist,
            &req.album,
            &resolved_cover,
            lyrics.as_deref(),
        );
    }

    // 4) 解析入库 + 标记已下载 + 保存目录纳入扫描。
    //    明显坏掉的文件（既解不出时长、前端也没给时长、体积又小）不再
    //    静默入库——空/半截文件曾以 0 秒坏曲目的身份混进资料库
    let parsed = crate::library::parse_track(&final_dest, &state.app_data);
    let mut track = match parsed {
        Some(t) if t.duration > 0.0 || req.duration_ms > 0 || received >= 64 * 1024 => t,
        _ => {
            let _ = std::fs::remove_file(&final_dest);
            return Err(crate::i18n::pick(
                "下载的文件无法解析为有效音频，已删除",
                "Downloaded file is not valid audio and was removed",
            )
            .into());
        }
    };
    // 文件标签缺失时长时，用前端传入的元数据时长兜底
    if track.duration == 0.0 && req.duration_ms > 0 {
        track.duration = req.duration_ms as f64 / 1000.0;
    }
    {
        let conn = state.db.lock();
        db::upsert_track(&conn, &track);
        // 先确保 online_tracks 存在该记录（从搜索页直接下载从未播放/收藏的曲目时也能记入下载历史）
        db::upsert_online_track(
            &conn,
            &req.kind,
            &req.id,
            title,
            &req.artist,
            &req.album,
            &req.cover_url,
            req.duration_ms as i64,
            &req.media_mid,
            false,
        );
        db::mark_online_downloaded(&conn, &req.kind, &req.id);
        // 登记下载根目录（而非单个歌单子目录），扫描器 WalkDir 会递归扫描全部子目录，
        // 避免监控目录列表膨胀，也让资料库的按目录分类直接展示各歌单子目录
        let norm_dir = crate::library::norm_path(base_dir);
        let _ = db::add_folder(&conn, &norm_dir);
    }
    state
        .library_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let final_name = final_dest
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(final_name)
}

/// “我喜欢”列表：在线条目部分
#[tauri::command]
pub async fn liked_online_list(
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::PlaylistEntryMeta>, String> {
    let conn = state.db.lock();
    Ok(db::liked_online_list(&conn)
        .into_iter()
        .map(|e| crate::models::PlaylistEntryMeta {
            rowid: 0,
            kind: e.kind,
            track_id: None,
            online_id: Some(e.online_id),
            title: e.title,
            artist: e.artist,
            album: e.album,
            cover: e.cover,
            duration: e.duration,
            media_mid: e.media_mid,
            vip: e.vip,
            last_played: 0,
            liked_at: e.liked_at,
        })
        .collect())
}

/// 下载历史：已下载到本地的在线曲目（下载管理视图用）
#[tauri::command]
pub async fn downloaded_online_list(
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::PlaylistEntryMeta>, String> {
    let conn = state.db.lock();
    Ok(db::downloaded_online_list(&conn)
        .into_iter()
        .map(|e| crate::models::PlaylistEntryMeta {
            rowid: 0,
            kind: e.kind,
            track_id: None,
            online_id: Some(e.online_id),
            title: e.title,
            artist: e.artist,
            album: e.album,
            cover: e.cover,
            duration: e.duration,
            media_mid: e.media_mid,
            vip: e.vip,
            last_played: 0,
            liked_at: 0,
        })
        .collect())
}

/// “最近播放”的在线曲目部分（最近播放过的，按时间倒序）
#[tauri::command]
pub async fn recent_online_list(
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::PlaylistEntryMeta>, String> {
    let conn = state.db.lock();
    Ok(db::recent_online_list(&conn, 100)
        .into_iter()
        .map(|e| crate::models::PlaylistEntryMeta {
            rowid: 0,
            kind: e.kind,
            track_id: None,
            online_id: Some(e.online_id),
            title: e.title,
            artist: e.artist,
            album: e.album,
            cover: e.cover,
            duration: e.duration,
            media_mid: e.media_mid,
            vip: e.vip,
            last_played: e.last_played,
            liked_at: 0,
        })
        .collect())
}

/// 获取下载保存目录（custom 为空时用 default）
#[tauri::command]
pub async fn save_dir_get(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let conn = state.db.lock();
    let custom = db::get_setting(&conn, "save_dir").unwrap_or_default();
    Ok(json!({
        "dir": custom,
        "default": state.app_data.join("下载音乐").to_string_lossy(),
    }))
}

#[tauri::command]
pub async fn save_dir_set(state: State<'_, AppState>, dir: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&dir);
    if !p.is_dir() {
        return Err(crate::i18n::pick("该路径不是文件夹", "Path is not a directory").into());
    }
    let conn = state.db.lock();
    db::set_setting(&conn, "save_dir", &dir);
    Ok(())
}

fn http_get_for(kind: &str, url: &str) -> Result<(u64, impl std::io::Read), String> {
    // 连接与读取分段超时：整体超时会在大文件下载中途掐断连接；
    // 国内音源一律直连，Navidrome 直连优先并在失败时自动回退系统代理。
    let resp = if kind == "navidrome" {
        crate::net::call_direct_then_proxy(url, std::time::Duration::from_secs(30), |agent| {
            agent.get(url).set("User-Agent", "Mozilla/5.0").call()
        })
    } else {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(10))
            .timeout_read(std::time::Duration::from_secs(30))
            .build();
        let mut req = agent.get(url).set("User-Agent", "Mozilla/5.0");
        if kind == "qq" {
            req = req
                .set("Referer", "https://y.qq.com/")
                .set("User-Agent", crate::qq::UA);
        }
        if kind == "bilibili" {
            // B 站 CDN 部分边缘节点裸请求 403
            req = req
                .set("Referer", "https://www.bilibili.com/")
                .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
        }
        req.call()
    }
    .map_err(|e| {
        let msg = crate::net::sanitize_err(&e);
        crate::i18n::pick(format!("下载失败: {msg}"), format!("Download failed: {msg}"))
    })?;
    let total: u64 = resp
        .header("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    Ok((total, resp.into_reader()))
}

/// 给下载的音频写标签（标题/艺术家/专辑/封面/歌词）
fn write_tags(
    path: &std::path::Path,
    title: &str,
    artist: &str,
    album: &str,
    cover_url: &str,
    lyrics: Option<&str>,
) {
    let _ = (|| -> Result<(), String> {
        use lofty::prelude::*;
        let mut tagged = lofty::read_from_path(path).map_err(|e| e.to_string())?;
        let tag_type = tagged.file_type().primary_tag_type();
        {
            let tag = match tagged.primary_tag_mut() {
                Some(t) => t,
                None => {
                    tagged.insert_tag(lofty::tag::Tag::new(tag_type));
                    tagged
                        .primary_tag_mut()
                        .ok_or(crate::i18n::pick("无主标签", "Missing primary tag"))?
                }
            };
            tag.insert_text(lofty::tag::ItemKey::TrackTitle, title.to_string());
            if !artist.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::TrackArtist, artist.to_string());
            }
            if !album.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::AlbumTitle, album.to_string());
            }
            if let Some(lrc) = lyrics.filter(|l| !l.trim().is_empty()) {
                tag.insert_text(lofty::tag::ItemKey::Lyrics, lrc.to_string());
            }
            if !cover_url.is_empty() {
                let cover_res = if cover_url.contains("/rest/getCoverArt") {
                    crate::net::call_direct_then_proxy(
                        cover_url,
                        std::time::Duration::from_secs(15),
                        |agent| {
                            agent
                                .get(cover_url)
                                .set("User-Agent", "Mozilla/5.0")
                                .timeout(std::time::Duration::from_secs(15))
                                .call()
                        },
                    )
                } else {
                    crate::net::shared_agent()
                        .get(cover_url)
                        .set("User-Agent", "Mozilla/5.0")
                        .timeout(std::time::Duration::from_secs(15))
                        .call()
                };
                if let Ok(resp) = cover_res {
                    let mut data = Vec::new();
                    if resp
                        .into_reader()
                        .take(8 * 1024 * 1024)
                        .read_to_end(&mut data)
                        .is_ok()
                        && !data.is_empty()
                    {
                        let mime = if cover_url.contains(".png") {
                            lofty::picture::MimeType::Png
                        } else {
                            lofty::picture::MimeType::Jpeg
                        };
                        let pic = lofty::picture::Picture::new_unchecked(
                            lofty::picture::PictureType::CoverFront,
                            Some(mime),
                            None,
                            data,
                        );
                        tag.push_picture(pic);
                    }
                }
            }
        }
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        tagged
            .save_to(&mut file, lofty::config::WriteOptions::default())
            .map_err(|e| e.to_string())?;
        Ok(())
    })();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocate_unique_subdir_handles_duplicates_and_illegal_chars() {
        let root = std::env::temp_dir().join(format!("rustmusic-dl-subdir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let (d1, p1) = allocate_unique_subdir(&root, "周杰伦/精选:*?").unwrap();
        assert_eq!(d1, "周杰伦 精选");
        assert!(p1.is_dir());

        let (d2, p2) = allocate_unique_subdir(&root, "周杰伦/精选").unwrap();
        assert_eq!(d2, "周杰伦 精选 (2)");
        assert!(p2.is_dir());

        let (d3, p3) = allocate_unique_subdir(&root, "周杰伦 精选").unwrap();
        assert_eq!(d3, "周杰伦 精选 (3)");
        assert!(p3.is_dir());

        // Windows 保留设备名规避
        let (d4, _) = allocate_unique_subdir(&root, "CON").unwrap();
        assert_eq!(d4, "CON_");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_sub_dir_blocks_traversal() {
        assert!(validate_sub_dir("周杰伦精选 (2)").is_ok());
        assert!(validate_sub_dir("..").is_err());
        assert!(validate_sub_dir("../evil").is_err());
        assert!(validate_sub_dir("a/b").is_err());
        assert!(validate_sub_dir("a\\b").is_err());
        assert!(validate_sub_dir("C:foo").is_err());
        assert!(validate_sub_dir("NUL").is_err());
    }
}
