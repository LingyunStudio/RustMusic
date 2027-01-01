//! 媒体库：曲目列表 / 文件夹管理 / 扫描进度 / 拖拽导入 / 喜欢

use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::library;
use crate::models::{Folder, TrackMeta};
use crate::AppState;
// ---------- 媒体库 ----------

#[tauri::command]
pub async fn list_tracks(state: State<'_, AppState>) -> Result<Vec<TrackMeta>, String> {
    let conn = state.db.lock();
    // 返回全量记录（含 missing 软删除），由前端按视图过滤：
    // 资料库隐藏 missing，“我喜欢/最近播放”保留记录（文件没了也显示，仅是引用）
    Ok(db::list_tracks(&conn))
}

/// 最近一次扫描进度快照（WebView 挂起期间 scan://progress 事件丢失，恢复后补发）
#[tauri::command]
pub async fn get_scan_state(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(state.scan_last.lock().clone())
}

#[tauri::command]
pub async fn list_folders(state: State<'_, AppState>) -> Result<Vec<Folder>, String> {
    let conn = state.db.lock();
    Ok(db::list_folders(&conn))
}

#[tauri::command]
pub async fn add_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.is_dir() {
        return Err(crate::i18n::pick("该路径不是文件夹", "Path is not a directory").into());
    }
    let norm = library::norm_path(&p);
    let added = {
        let conn = state.db.lock();
        db::add_folder(&conn, &norm).map(|(_, added)| added)?
    };
    if added {
        library::spawn_scan(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_folder(
    state: State<'_, AppState>,
    app: AppHandle,
    id: i64,
) -> Result<(), String> {
    {
        let conn = state.db.lock();
        db::remove_folder(&conn, id)?;
    }
    library::spawn_scan(&app);
    Ok(())
}

#[tauri::command]
pub async fn rescan(app: AppHandle) -> Result<(), String> {
    library::spawn_scan(&app);
    Ok(())
}

/// 在系统文件管理器中打开文件夹
#[tauri::command]
pub async fn open_folder(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        let _ = std::fs::create_dir_all(&p);
    }
    if !p.is_dir() {
        return Err(crate::i18n::pick("该路径不是文件夹", "Path is not a directory").into());
    }
    #[cfg(windows)]
    // explorer 已打开该目录时聚焦，否则新开窗口
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "linux")]
    let mut cmd = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    {
        cmd.arg(&path).spawn().map_err(|e| {
            crate::i18n::pick(
                format!("打开文件管理器失败: {e}"),
                format!("Failed to open file manager: {e}"),
            )
        })?;
        return Ok(());
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    Err(crate::i18n::pick("当前平台不支持", "Not supported on this platform").into())
}
#[derive(serde::Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DropResult {
    pub folders_added: u32,
    pub tracks_added: Vec<crate::models::TrackMeta>,
}

/// 拖拽导入：文件夹加入媒体库，音频文件直接入库
#[tauri::command]
pub async fn drop_paths(app: AppHandle, paths: Vec<String>) -> Result<DropResult, String> {
    let task_app = app.clone();
    super::blocking(move || drop_paths_task(&task_app, paths)).await
}

/// 同步任务体：parse_track 会解码内嵌封面（大图可达数十 MB），多文件拖拽明显耗时
fn drop_paths_task(app: &AppHandle, paths: Vec<String>) -> Result<DropResult, String> {
    let state = app.state::<AppState>();
    let mut folders_added = 0u32;
    let mut tracks_added = Vec::new();
    let mut need_scan = false;
    for p in paths {
        let pb = std::path::PathBuf::from(&p);
        if !pb.exists() {
            continue;
        }
        if pb.is_dir() {
            let norm = library::norm_path(&pb);
            let conn = state.db.lock();
            if let Ok((_, added)) = db::add_folder(&conn, &norm) {
                if added {
                    folders_added += 1;
                    need_scan = true;
                }
            }
        } else if library::is_audio(&pb) {
            let app_data = state.app_data.clone();
            if let Some(t) = library::parse_track(&pb, &app_data) {
                let conn = state.db.lock();
                db::upsert_track(&conn, &t)?;
                if let Some(meta) = db::get_track_by_path(&conn, &t.path) {
                    tracks_added.push(meta);
                }
            }
        }
    }
    if need_scan {
        library::spawn_scan(app);
    }
    Ok(DropResult {
        folders_added,
        tracks_added,
    })
}
// ---------- 喜欢 / 统计 ----------

#[tauri::command]
pub async fn like_track(state: State<'_, AppState>, id: i64, liked: bool) -> Result<(), String> {
    let conn = state.db.lock();
    db::like_track(&conn, id, liked)?;
    Ok(())
}

/// 批量喜欢/取消喜欢（多选场景）：单事务提交
#[tauri::command]
pub async fn like_tracks(
    state: State<'_, AppState>,
    ids: Vec<i64>,
    liked: bool,
) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let conn = state.db.lock();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for id in ids {
        db::like_track(&tx, id, liked)?;
    }
    tx.commit().map_err(|e| e.to_string())
}

// ---------- 删除曲目 ----------

#[tauri::command]
pub async fn delete_track(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<(), String> {
    delete_tracks(app, state, vec![id]).await.map(|_| ())
}

#[tauri::command]
pub async fn delete_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Result<Vec<i64>, String> {
    let _ = state;
    let task_app = app.clone();
    super::blocking(move || delete_tracks_task(&task_app, ids)).await
}

fn delete_tracks_task(app: &AppHandle, ids: Vec<i64>) -> Result<Vec<i64>, String> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let state = app.state::<AppState>();
    let engine = super::engine_clone(&state);

    // 如果正在播放其中某首，先停止播放释放文件句柄
    let current_id =
        engine.current.read().as_ref().and_then(
            |info| {
                if info.kind == "track" {
                    info.id
                } else {
                    None
                }
            },
        );
    if let Some(cid) = current_id {
        if ids.contains(&cid) {
            engine.stop();
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
    }

    let _edits = library::write::FILE_EDITS.lock();
    let mut successful_ids = Vec::with_capacity(ids.len());
    let mut candidate_covers = std::collections::HashSet::new();
    let mut last_err = None;

    for id in &ids {
        let meta = {
            let conn = state.db.lock();
            db::get_track(&conn, *id)
        };
        let Some(t) = meta else {
            continue;
        };

        let pb = std::path::PathBuf::from(&t.path);
        let exists = match pb.try_exists() {
            Ok(exists) => exists,
            Err(e) => {
                last_err = Some(e.to_string());
                continue;
            }
        };
        if exists {
            if pb.metadata().is_ok_and(|m| m.permissions().readonly()) {
                last_err = Some(
                    crate::i18n::pick("只读文件未删除", "Read-only file was preserved").to_string(),
                );
                continue;
            }
            if let Err(e) = std::fs::remove_file(&pb) {
                last_err = Some(crate::i18n::pick(
                    format!("删除文件失败 ({}): {e}", t.path),
                    format!("Failed to delete file ({}): {e}", t.path),
                ));
                continue;
            }
            // The user confirmed deletion of the audio only. Sidecars may be shared.
        }

        if !t.cover.is_empty() {
            candidate_covers.insert(t.cover);
        }

        successful_ids.push(*id);
    }

    if successful_ids.is_empty() {
        if let Some(error) = last_err {
            return Err(error);
        }
    }

    if !successful_ids.is_empty() {
        let unreferenced_covers: Vec<String> = {
            let conn = state.db.lock();
            db::delete_tracks(&conn, &successful_ids)?;
            // 内容哈希去重后同专辑多首曲目共享同一封面路径：仅当库内再无任何曲目引用该封面时才删除磁盘图片
            candidate_covers
                .into_iter()
                .filter(|c| !db::is_cover_referenced(&conn, c))
                .collect()
        };
        let covers_dir = state.app_data.join("covers");
        for cover_str in unreferenced_covers {
            let cov = std::path::PathBuf::from(&cover_str);
            let is_cache = if let (Ok(p1), Ok(p2)) = (cov.canonicalize(), covers_dir.canonicalize())
            {
                p1.starts_with(p2)
            } else {
                cov.starts_with(&covers_dir)
            };
            if is_cache && cov.exists() {
                let _ = std::fs::remove_file(&cov);
                if let (Some(stem), Some(ext)) = (
                    cov.file_stem().and_then(|s| s.to_str()),
                    cov.extension().and_then(|e| e.to_str()),
                ) {
                    let small = cov.with_file_name(format!("{stem}_s.{ext}"));
                    let _ = std::fs::remove_file(small);
                }
            }
        }
    }

    Ok(successful_ids)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTrackTagsReq {
    pub id: i64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_no: i64,
    pub year: i64,
}

/// 编辑本地音频文件内嵌标签（ID3 / VorbisComment / MP4 atoms）并同步刷新 SQLite 元数据。
#[tauri::command]
pub async fn update_track_tags(
    app: AppHandle,
    req: UpdateTrackTagsReq,
) -> Result<TrackMeta, String> {
    let task_app = app.clone();
    super::blocking(move || update_track_tags_task(&task_app, req)).await
}

fn update_track_tags_task(app: &AppHandle, req: UpdateTrackTagsReq) -> Result<TrackMeta, String> {
    use lofty::config::WriteOptions;
    use lofty::prelude::*;
    use lofty::tag::Tag;

    let state = app.state::<AppState>();
    let existing = {
        let conn = state.db.lock();
        db::get_track(&conn, req.id)
    }
    .ok_or_else(|| crate::i18n::pick("曲目不存在", "Track not found").to_string())?;

    let path = std::path::PathBuf::from(&existing.path);
    if !path.is_file() {
        return Err(crate::i18n::pick("本地音频文件不存在", "Local audio file does not exist").into());
    }

    let title = req.title.trim().to_string();
    if title.is_empty() {
        return Err(crate::i18n::pick("歌曲标题不能为空", "Track title cannot be empty").into());
    }
    let artist = req.artist.trim().to_string();
    let album = req.album.trim().to_string();
    let album_artist = req.album_artist.trim().to_string();
    let track_no = req.track_no.max(0);
    let year = req.year.max(0);

    let _edits = library::write::FILE_EDITS.lock();
    library::write::replace(&path, true, true, |tmp| {
        let mut tagged_file = library::read_from_path(tmp).map_err(|e| {
            crate::i18n::pick(
                format!("读取音频标签失败（格式可能不支持写入）：{e}"),
                format!("Failed to read audio tags: {e}"),
            )
        })?;

        let primary_type = tagged_file.primary_tag_type();
        if tagged_file.primary_tag().is_none() && tagged_file.first_tag().is_none() {
            tagged_file.insert_tag(Tag::new(primary_type));
        }
        let tag = if tagged_file.primary_tag().is_some() {
            tagged_file.primary_tag_mut()
        } else {
            tagged_file.first_tag_mut()
        }
        .ok_or_else(|| {
            crate::i18n::pick("该音频容器不支持标签写入", "This audio container does not support tag editing")
                .to_string()
        })?;

        tag.set_title(title.clone());
        if artist.is_empty() {
            tag.remove_artist();
        } else {
            tag.set_artist(artist.clone());
        }
        if album.is_empty() {
            tag.remove_album();
        } else {
            tag.set_album(album.clone());
        }
        if album_artist.is_empty() {
            tag.remove_key(&ItemKey::AlbumArtist);
        } else {
            tag.insert_text(ItemKey::AlbumArtist, album_artist.clone());
        }
        if track_no > 0 {
            tag.set_track(track_no as u32);
        } else {
            tag.remove_track();
        }
        if year > 0 {
            tag.set_year(year as u32);
        } else {
            tag.remove_year();
        }

        tag.save_to_path(tmp, WriteOptions::default()).map_err(|e| {
            crate::i18n::pick(
                format!("写入音频标签失败（若该曲目正在播放请先暂停或切歌后重试）：{e}"),
                format!("Failed to write audio tags (if currently playing, switch tracks and retry): {e}"),
            )
        })
    })?;

    let (size, mtime) = match std::fs::metadata(&path) {
        Ok(m) => {
            let sz = m.len() as i64;
            let mt = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(existing.mtime);
            (sz, mt)
        }
        Err(_) => (existing.size, existing.mtime),
    };

    let updated = {
        let conn = state.db.lock();
        db::update_track_tags(
            &conn,
            req.id,
            &title,
            &artist,
            &album,
            &album_artist,
            track_no,
            year,
            size,
            mtime,
        )
    }
    .ok_or_else(|| crate::i18n::pick("更新数据库元数据失败", "Failed to update database metadata").to_string())?;

    state
        .library_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Ok(updated)
}
