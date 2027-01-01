//! QQ 音乐：搜索 / 播放取链 / 扫码登录与自动续期 / 歌词 / 榜单歌单

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;
use crate::lyrics;
use crate::models::LyricsPayload;
use crate::provider_auth::{
    clear_qq_session, load_qq_session, maybe_spawn_proactive_refresh, qq_with_auto_refresh,
    refresh_qq_session_locked, save_qq_credential,
};
use crate::qq::RefreshError;
use crate::AppState;

use super::{engine_clone, notify_quality_fallback};

// ---------- QQ 音乐在线曲库 ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QqPlayReq {
    pub songmid: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub album_mid: String,
    #[serde(default)]
    pub media_mid: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// 搜索结果里的 VIP 标志，用于播放失败分类（权益不足 vs 真无版权）
    #[serde(default)]
    pub vip: bool,
}

#[tauri::command]
pub async fn qq_search(keyword: String, page: Option<i64>) -> Result<serde_json::Value, String> {
    let songs = super::blocking(move || crate::qq::search(&keyword, 30, page.unwrap_or(1))).await?;
    Ok(json!({ "songs": songs }))
}

#[tauri::command]
pub async fn qq_search_suggest(
    keyword: String,
) -> Result<crate::models::OnlineSearchSuggest, String> {
    super::blocking(move || crate::qq::search_suggest(&keyword)).await
}

#[tauri::command]
pub async fn qq_play(app: AppHandle, request_id: u64, track: QqPlayReq) -> Result<(), String> {
    super::resolve_play(app, request_id, move |app| {
        qq_play_task(app, request_id, track)
    }).await
}

/// 同步任务体：取链是阻塞网络调用（经 blocking 在专用线程池执行）
fn qq_play_task(app: &AppHandle, request_id: u64, track: QqPlayReq) -> Result<(), String> {
    let state = app.state::<AppState>();
    let quality_setting = {
        let conn = state.db.lock();
        super::source_quality(&conn, "qq")
    };
    let quality = super::resolve_quality("qq", &quality_setting);
    let (url, _ext, quality_label) = qq_with_auto_refresh(app, |musicid, musickey| {
        crate::qq::song_url(
            &track.songmid,
            &track.media_mid,
            musicid,
            musickey,
            &quality,
            track.vip,
        )
    })?;
    notify_quality_fallback(
        app,
        "QQ 音乐",
        &quality_setting,
        quality_label,
        crate::i18n::pick(
            "账号权益未含该音质或该曲无对应音源版本",
            "membership doesn't include this quality or no matching track version exists",
        ),
    );
    // 封面优先用数据库存的完整 URL（歌单导入时已写入），缺失再拼 album_mid
    let cover = {
        let conn = state.db.lock();
        db::get_online_cover(&conn, "qq", &track.songmid).unwrap_or_else(|| {
            if track.album_mid.is_empty() {
                String::new()
            } else {
                format!(
                    "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                    track.album_mid
                )
            }
        })
    };
    let info = TrackInfo {
        preload_index: None,
        request_id: None,
        id: None,
        kind: "qq".into(),
        path: String::new(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        cover: cover.clone(),
        duration_ms: track.duration_ms,
        nid: None,
        qid: Some(track.songmid.clone()),
        kgid: None,
        quality: Some(quality_label.to_string()),
    };
    // 记录到“最近播放”（在线曲目元数据轻量入库）
    engine_clone(&state).check_request(request_id)?;
    engine_clone(&state).play_url(
        request_id,
        url,
        info,
        (&track.media_mid).to_owned(),
        track.vip,
    )
}

#[tauri::command]
pub async fn qq_lyric(app: AppHandle, songmid: String) -> Result<LyricsPayload, String> {
    let state = app.state::<AppState>();
    let cache_kind = db::online_lyrics_cache_kind("qq");
    let cached = {
        let conn = state.db.lock();
        db::get_lyrics_cache(&conn, cache_kind, &songmid)
    };
    if let Some(json) = cached {
        if let Ok(p) = serde_json::from_str::<LyricsPayload>(&json) {
            return Ok(p);
        }
    }
    // 优先走 musicu GetPlayLyricInfo（覆盖逐字 QRC 与行级 LRC，登录/匿名均返回官方译文）；
    // 失败或无有效时间轴时再回落旧行级接口 fcg_query_lyric_new.fcg
    let task_app = app.clone();
    let songmid_for_task = songmid.clone();
    let payload = super::blocking(move || -> Result<LyricsPayload, String> {
        let songmid = songmid_for_task;
        let has_login = {
            let st = task_app.state::<AppState>();
            load_qq_session(&st).is_some()
        };
        let play_res = if has_login {
            match qq_with_auto_refresh(&task_app, |musicid, musickey| {
                crate::qq::play_lyric_info(&songmid, Some((musicid, musickey)))
            }) {
                Ok(v) => Ok(v),
                Err(e) => {
                    eprintln!("[qq] {songmid} 登录态 GetPlayLyricInfo 失败（{e}），尝试匿名通道");
                    crate::qq::play_lyric_info(&songmid, None)
                }
            }
        } else {
            crate::qq::play_lyric_info(&songmid, None)
        };
        if let Ok(Some(ql)) = play_res {
            let mut p = lyrics::parse_online(&ql.lrc);
            if p.synced {
                if let Some(t) = &ql.trans {
                    lyrics::attach_translations(&mut p, t);
                }
                let mut payload = LyricsPayload::new(true, p.lines);
                payload.source = Some(if ql.is_qrc { "逐字 QRC" } else { "行级 LRC" }.into());
                return Ok(payload);
            }
        }
        eprintln!("[qq] {songmid} GetPlayLyricInfo 不可用，回落行级 LRC");
        let lt = crate::qq::lyric(&songmid)?;
        let Some(lt) = lt else {
            return Ok(LyricsPayload::new(false, vec![]));
        };
        let mut p = lyrics::parse_online(&lt.lrc);
        if let Some(t) = &lt.trans {
            lyrics::attach_translations(&mut p, t);
        }
        let mut payload = LyricsPayload::new(p.synced, p.lines);
        if p.synced {
            payload.source = Some("行级 LRC".into());
        }
        Ok(payload)
    })
    .await?;
    if !payload.lines.is_empty() {
        if let Ok(json) = serde_json::to_string(&payload) {
            let conn = state.db.lock();
            db::set_lyrics_cache(&conn, cache_kind, &songmid, &json);
        }
    }
    Ok(payload)
}

#[tauri::command]
pub async fn qq_qr_create() -> Result<serde_json::Value, String> {
    let (qrsig, qr) = super::blocking(crate::qq::qr_create).await?;
    Ok(json!({ "qrsig": qrsig, "qr": qr }))
}

#[tauri::command]
pub async fn qq_qr_check(
    state: State<'_, AppState>,
    qrsig: String,
) -> Result<serde_json::Value, String> {
    let r = super::blocking(move || crate::qq::qr_check(&qrsig)).await?;
    save_qq_credential(&state, &r)?;
    Ok(json!({ "status": r.status, "nickname": r.nickname }))
}

#[tauri::command]
pub async fn qq_wx_qr_create() -> Result<serde_json::Value, String> {
    let r = super::blocking(crate::qq::wx_qr_create).await?;
    Ok(json!({ "uuid": r.uuid, "qr": r.qr }))
}

/// 微信扫码状态：一次调用 = 一次长轮询（服务端挂起约 15s），前端循环调用
#[tauri::command]
pub async fn qq_wx_qr_check(
    state: State<'_, AppState>,
    uuid: String,
) -> Result<serde_json::Value, String> {
    let r = super::blocking(move || crate::qq::wx_qr_check(&uuid)).await?;
    save_qq_credential(&state, &r)?;
    Ok(json!({ "status": r.status, "nickname": r.nickname }))
}

#[tauri::command]
pub async fn qq_status(app: AppHandle) -> Result<serde_json::Value, String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let (generation, session) = crate::provider_auth::session_snapshot(&state);
        let Some(sess) = session else {
            return Ok(json!({ "loggedIn": false, "nickname": "" }));
        };
        let now = crate::qq::now_secs();
        if sess.is_expired_at(now) {
            if sess.can_refresh() {
                match refresh_qq_session_locked(
                    Some(&task_app),
                    &state,
                    Some(&sess.musickey),
                    false,
                ) {
                    Ok(fresh) => {
                        return Ok(json!({ "loggedIn": true, "nickname": fresh.nickname }));
                    }
                    Err(RefreshError::AuthExpired(_, _)) => {
                        if crate::qq::check_session_expired(&sess.musicid, &sess.musickey)
                            == Some(true)
                        {
                            if crate::provider_auth::clear_qq_if_current(Some(&task_app), &state, generation, false) {
                                return Ok(json!({ "loggedIn": false, "nickname": "" }));
                            }
                        }
                    }
                    Err(_) => {}
                }
            } else if crate::qq::check_session_expired(&sess.musicid, &sess.musickey) == Some(true)
            {
                if crate::provider_auth::clear_qq_if_current(Some(&task_app), &state, generation, false) {
                    return Ok(json!({ "loggedIn": false, "nickname": "" }));
                }
            }
        } else if sess.needs_proactive_refresh(now) {
            maybe_spawn_proactive_refresh(task_app.clone(), sess.musickey.clone());
        }
        let current = load_qq_session(&state);
        Ok(json!({ "loggedIn": current.is_some(), "nickname": current.map(|s| s.nickname).unwrap_or_default() }))
    })
    .await
}

#[tauri::command]
pub async fn qq_logout(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    clear_qq_session(Some(&app), &state, false)?;
    Ok(())
}

// ---------- 榜单 / 随机推荐（网易云、QQ，匿名可用） ----------

#[tauri::command]
pub async fn qq_toplists() -> Result<serde_json::Value, String> {
    let toplists = super::blocking(crate::qq::toplists).await?;
    Ok(json!({ "toplists": toplists }))
}

#[tauri::command]
pub async fn qq_toplist_tracks(
    top_id: i64,
    page: Option<i64>,
) -> Result<serde_json::Value, String> {
    let page = page.unwrap_or(1).max(1);
    let songs = super::blocking(move || crate::qq::toplist_tracks(top_id, page)).await?;
    Ok(json!({ "songs": songs, "hasMore": songs.len() as i64 >= 100 }))
}

#[tauri::command]
pub async fn qq_random_playlist() -> Result<crate::qq::QqPublicPlaylist, String> {
    super::blocking(crate::qq::random_playlist).await
}

#[tauri::command]
pub async fn qq_user_playlists(app: AppHandle) -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    let task_app = app.clone();
    super::blocking(move || {
        qq_with_auto_refresh(&task_app, |musicid, musickey| {
            crate::qq::user_playlists(musicid, musickey)
        })
    })
    .await
}

/// 导入 QQ 音乐歌单：远程 dissid 拉曲目 → 查找/合并/创建本地播放列表。
/// 语义与网易云版一致：已有列表去重合并、顺序不动，新歌追加末尾。
/// 返回 (本地播放列表 id, 本次实际新增条数)
#[tauri::command]
pub async fn qq_import_playlist(
    app: AppHandle,
    remote_pid: i64,
    name: String,
) -> Result<(i64, i64), String> {
    let task_app = app.clone();
    super::blocking(move || qq_import_playlist_task(&task_app, remote_pid, name)).await
}

/// 同步任务体：歌单拉取是阻塞网络调用（经 blocking 在专用线程池执行）
fn qq_import_playlist_task(
    app: &AppHandle,
    remote_pid: i64,
    name: String,
) -> Result<(i64, i64), String> {
    let state = app.state::<AppState>();
    let stored_euin = {
        let conn = state.db.lock();
        db::get_setting(&conn, "qq_encrypt_uin").unwrap_or_default()
    };
    let songs = if load_qq_session(&state).is_some() {
        qq_with_auto_refresh(app, |musicid, musickey| {
            crate::qq::playlist_tracks(
                remote_pid,
                musicid,
                musickey,
                &crate::qq::encrypt_uin_of(musicid, &stored_euin),
            )
        })?
    } else {
        crate::qq::public_playlist_tracks(remote_pid)?.songs
    };
    let rows: Vec<db::OnlineTrackRow> = songs
        .iter()
        .map(|t| db::OnlineTrackRow {
            rid: t.id.clone(),
            title: t.name.clone(),
            artist: t.singer.clone(),
            album: t.album.clone(),
            // 封面按 album_mid 拼 CDN 规则 URL（空 album_mid 置空避免 404 坏链）
            cover: if t.album_mid.is_empty() {
                String::new()
            } else {
                format!(
                    "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                    t.album_mid
                )
            },
            duration_ms: t.duration_ms as i64,
            media_mid: t.media_mid.clone(),
            vip: t.vip,
        })
        .collect();
    let (list_id, added) = {
        let conn = state.db.lock();
        db::import_online_tracks(&conn, "qq", &remote_pid.to_string(), &name, &rows)?
    };
    Ok((list_id, added))
}

#[tauri::command]
pub async fn qq_search_typed(
    keyword: String,
    search_type: String,
    page: Option<i64>,
) -> Result<crate::qq::QqTypedSearchResult, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    super::blocking(move || crate::qq::search_typed(&keyword, &search_type, 30, page)).await
}

#[tauri::command]
pub async fn qq_singer_tracks(
    singer_mid: String,
    page: Option<i64>,
) -> Result<crate::qq::QqCollectionDetail, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    super::blocking(move || crate::qq::singer_tracks(&singer_mid, page)).await
}

#[tauri::command]
pub async fn qq_album_tracks(album_mid: String) -> Result<crate::qq::QqCollectionDetail, String> {
    super::blocking(move || crate::qq::album_tracks(&album_mid)).await
}

#[tauri::command]
pub async fn qq_playlist_tracks(disstid: i64) -> Result<crate::qq::QqPublicPlaylist, String> {
    super::blocking(move || crate::qq::public_playlist_tracks(disstid)).await
}
