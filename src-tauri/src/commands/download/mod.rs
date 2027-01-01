//! 在线歌曲收藏 / 下载到本地（写标签入库）/ 我喜欢与最近播放在线条目

use serde_json::json;
use std::io::{Read, Write};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;
use crate::provider_auth::{bili_cookies_opt, kg_prepare, netease_cookie, qq_with_auto_refresh};
use crate::AppState;
// The serial dispatcher and rate-limit cooldown live in the main WebView.
#[tauri::command]
pub fn set_download_queue_busy(app: AppHandle, state: State<'_, AppState>, busy: bool) {
    use std::sync::atomic::Ordering;
    state.download_queue_busy.store(busy, Ordering::SeqCst);
    if !busy {
        crate::webview_suspend::schedule_resuspend(&app);
    } else if state.webview_suspended.load(Ordering::SeqCst) {
        crate::webview_suspend::resume_main_webview(&app, true);
    }
}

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

mod fs;
mod tags;

use fs::{allocate_unique_subdir, sanitize_filename, save_dir, sniff_audio_ext, validate_sub_dir};
use tags::write_tags;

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
        "fullPath": crate::fs_util::norm_path(&full_path),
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
        )?;
        db::like_online_track(&conn, &kind, &rid)?;
    } else {
        db::unlike_online_track(&conn, &kind, &rid)?;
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
            let id: i64 = req.id.parse().map_err(|_| {
                crate::i18n::pick("网易云歌曲 ID 无效", "Invalid NetEase track ID").to_string()
            })?;
            let music_u = netease_cookie();
            let (u, br, ext, delivered_level) =
                crate::netease::song_url(id, music_u.as_deref(), &quality)?.ok_or_else(|| {
                    crate::i18n::pick(
                        "该歌曲暂无可播放链接",
                        "No playable stream URL for this track",
                    )
                })?;
            let label = super::netease_level_label(&delivered_level)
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
            let c = bili_cookies_opt();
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
    let dir = match req
        .sub_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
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
            return Err(
                crate::i18n::pick("该歌曲正在下载中", "This track is already downloading").into(),
            );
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
    let part = tempfile::Builder::new()
        .prefix(".rustmusic-download-")
        .suffix(".part")
        .tempfile_in(&dir)
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let result = download_to_dest(
        app,
        &state,
        &req,
        &url,
        &title,
        &base_dir,
        &dest,
        part,
        ext == "auto",
    );
    match result {
        Ok(final_name) => Ok(serde_json::json!({ "name": final_name, "quality": q_label })),
        Err(e) => Err(e),
    }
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
    temporary: tempfile::TempPath,
    auto_ext: bool,
) -> Result<String, String> {
    let part: &std::path::Path = temporary.as_ref();
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .open(part)
        .map_err(|e| {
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
                crate::i18n::pick(format!("下载失败: {e}"), format!("Download failed: {e}"))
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
                let suspended = app.try_state::<AppState>().is_some_and(|s| {
                    s.webview_suspended
                        .load(std::sync::atomic::Ordering::Relaxed)
                });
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
    if !crate::engine::has_audio_frame(part) {
        return finish_err(
            crate::i18n::pick(
                "下载内容没有可解码的音频帧",
                "Download contains no decodable audio frame",
            )
            .into(),
        );
    }
    if let Err(e) = temporary.persist_noclobber(&final_dest) {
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

    // 3) 取歌词并写标签（失败静默，保留官方双语译文）。B 站缓存是 fragmented MP4：
    //    lofty 无法安全写标签（可能损坏流），跳过——标题/时长由入库元数据兜底
    let lyrics = match req.kind.as_str() {
        "netease" => crate::netease::lyric(
            req.id.parse::<i64>().unwrap_or(0),
            netease_cookie().as_deref(),
        )
        .ok()
        .flatten()
        .map(|t| {
            let mut p = crate::lyrics::parse_online(&t.lrc);
            if let Some(tr) = &t.trans {
                crate::lyrics::attach_translations(&mut p, tr);
            }
            crate::lyrics::lines_to_lrc(&p.lines)
        }),
        "qq" => crate::qq::play_lyric_info(&req.id, None)
            .ok()
            .flatten()
            .map(|ql| {
                let mut p = crate::lyrics::parse_online(&ql.lrc);
                if let Some(tr) = &ql.trans {
                    crate::lyrics::attach_translations(&mut p, tr);
                }
                crate::lyrics::lines_to_lrc(&p.lines)
            })
            .or_else(|| {
                crate::qq::lyric(&req.id).ok().flatten().map(|lt| {
                    let mut p = crate::lyrics::parse_online(&lt.lrc);
                    if let Some(tr) = &lt.trans {
                        crate::lyrics::attach_translations(&mut p, tr);
                    }
                    crate::lyrics::lines_to_lrc(&p.lines)
                })
            }),
        "kugou" => crate::kugou::lyric(&req.id).ok().flatten().map(|kl| {
            let mut p = crate::lyrics::parse_online(&kl.lrc);
            if let Some(trans_lines) = &kl.trans_lines {
                crate::lyrics::attach_translation_lines(&mut p, trans_lines);
            }
            crate::lyrics::lines_to_lrc(&p.lines)
        }),
        _ => None,
    };
    if req.kind != "bilibili" {
        let resolved_cover = if req.cover_url.starts_with("nd-cover://") {
            crate::cover::resolve_cover_url_if_nd(state, &req.cover_url).unwrap_or_default()
        } else {
            req.cover_url.clone()
        };
        // A failed tag writer must not damage the already verified download.
        let _ = crate::library::write::replace(&final_dest, true, true, |copy| {
            write_tags(
                copy,
                title,
                &req.artist,
                &req.album,
                &req.cover_url,
                &resolved_cover,
                lyrics.as_deref(),
            );
            Ok(())
        });
    }

    // 4) 解析入库 + 标记已下载 + 保存目录纳入扫描。
    //    明显坏掉的文件（既解不出时长、前端也没给时长、体积又小）不再
    //    静默入库——空/半截文件曾以 0 秒坏曲目的身份混进资料库
    let parsed = crate::library::parse_track(&final_dest, &state.app_data);
    let mut track = match parsed {
        Some(t) if t.duration > 0.0 || crate::engine::has_audio_frame(&final_dest) => t,
        _ => {
            return Err(crate::i18n::pick(
                "下载文件已保留，但无法读取音频元数据",
                "Downloaded file preserved but metadata could not be read",
            )
            .into());
        }
    };
    // 文件标签缺失时长时，用前端传入的元数据时长兜底
    if track.duration == 0.0 && req.duration_ms > 0 {
        track.duration = req.duration_ms as f64 / 1000.0;
    }
    {
        let guard = state.db.lock();
        let conn = guard.unchecked_transaction().map_err(|e| e.to_string())?;
        db::upsert_track(&conn, &track)?;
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
        )?;
        db::mark_online_downloaded(&conn, &req.kind, &req.id, &track.path)?;
        // 登记下载根目录（而非单个歌单子目录），扫描器 WalkDir 会递归扫描全部子目录，
        // 避免监控目录列表膨胀，也让资料库的按目录分类直接展示各歌单子目录
        let norm_dir = crate::fs_util::norm_path(base_dir);
        db::add_folder(&conn, &norm_dir)?;
        conn.commit().map_err(|e| e.to_string())?;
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
            track_id: (e.track_id > 0).then_some(e.track_id),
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
    if super::settings::is_subpath(&p, &state.cache_root()) {
        return Err(crate::i18n::pick(
            "不能保存到缓存目录内",
            "Cannot save inside the managed cache",
        )
        .into());
    }
    db::save_setting(&conn, "save_dir", &dir)?;
    Ok(())
}

fn http_get_for(kind: &str, url: &str) -> Result<(u64, impl std::io::Read), String> {
    // 连接与读取分段超时：整体超时会在大文件下载中途掐断连接；
    // 按全局代理策略路由，Navidrome 在自动模式下优先直连并在失败时回退系统代理。
    let resp = if kind == "navidrome" {
        crate::net::call_direct_then_proxy(url, std::time::Duration::from_secs(30), |agent| {
            agent.get(url).set("User-Agent", "Mozilla/5.0").call()
        })
    } else {
        let agent = crate::net::build_configured_agent(
            std::time::Duration::from_secs(10),
            std::time::Duration::from_secs(30),
            None,
        );
        let mut req = agent.get(url).set("User-Agent", "Mozilla/5.0");
        if kind == "qq" {
            req = req
                .set("Referer", "https://y.qq.com/")
                .set("User-Agent", crate::net::BROWSER_UA);
        }
        if kind == "bilibili" {
            // B 站 CDN 部分边缘节点裸请求 403
            req = req
                .set("Referer", "https://www.bilibili.com/")
                .set("User-Agent", crate::net::BROWSER_UA);
        }
        req.call()
    }
    .map_err(|e| {
        let msg = crate::net::sanitize_err(&e);
        crate::i18n::pick(
            format!("下载失败: {msg}"),
            format!("Download failed: {msg}"),
        )
    })?;
    let total: u64 = resp
        .header("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    Ok((total, resp.into_reader()))
}
