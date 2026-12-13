//! 网易云音乐：搜索 / 播放取链 / 扫码登录 / 喜欢 / 歌词 / 榜单歌单

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;
use crate::lyrics;
use crate::models::LyricsPayload;
use crate::AppState;

use super::{engine_clone, notify_quality_fallback, quality_tag};
// ---------- 网易云在线曲库 ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeteasePlayReq {
    pub id: i64,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub duration_ms: u64,
}
pub(crate) fn netease_cookie(_state: &State<AppState>) -> Option<String> {
    crate::credentials::get("netease_music_u")
}

#[tauri::command]
pub async fn netease_search(
    state: State<'_, AppState>,
    keyword: String,
    offset: Option<i64>,
) -> Result<crate::netease::NetSearchResult, String> {
    let music_u = netease_cookie(&state);
    // 前端可控参数做钳制：异常大的 page/offset 会让乘法溢出（debug 直接 panic）
    let offset = offset.unwrap_or(0).clamp(0, 100_000);
    super::blocking(move || crate::netease::search(&keyword, 30, offset, music_u.as_deref())).await
}

#[tauri::command]
pub async fn netease_search_suggest(
    state: State<'_, AppState>,
    keyword: String,
) -> Result<crate::models::OnlineSearchSuggest, String> {
    let music_u = netease_cookie(&state);
    super::blocking(move || crate::netease::search_suggest(&keyword, music_u.as_deref())).await
}

#[tauri::command]
pub async fn netease_search_typed(
    state: State<'_, AppState>,
    keyword: String,
    search_type: String,
    offset: Option<i64>,
) -> Result<crate::netease::NetTypedSearchResult, String> {
    let music_u = netease_cookie(&state);
    let offset = offset.unwrap_or(0).clamp(0, 100_000);
    super::blocking(move || {
        crate::netease::search_typed(&keyword, &search_type, 30, offset, music_u.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn netease_artist_tracks(
    state: State<'_, AppState>,
    artist_id: i64,
) -> Result<crate::netease::NetCollectionDetail, String> {
    let music_u = netease_cookie(&state);
    super::blocking(move || crate::netease::artist_tracks(artist_id, music_u.as_deref())).await
}

#[tauri::command]
pub async fn netease_album_tracks(
    state: State<'_, AppState>,
    album_id: i64,
) -> Result<crate::netease::NetCollectionDetail, String> {
    let music_u = netease_cookie(&state);
    super::blocking(move || crate::netease::album_tracks(album_id, music_u.as_deref())).await
}

#[tauri::command]
pub async fn netease_playlist_tracks(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<serde_json::Value, String> {
    let music_u = netease_cookie(&state).unwrap_or_default();
    let songs =
        super::blocking(move || crate::netease::playlist_tracks(playlist_id, &music_u)).await?;
    Ok(json!({ "songs": songs }))
}

#[tauri::command]
pub async fn netease_play(app: AppHandle, track: NeteasePlayReq) -> Result<(), String> {
    let task_app = app.clone();
    super::blocking(move || netease_play_task(&task_app, track)).await
}

/// 网易云 weapi level 档位序（越大越高）；未知档位返回 0（不参与降档比较）
fn netease_level_rank(level: &str) -> i32 {
    match level {
        "jymaster" => 80, // 超清母带 (SVIP)
        "sky" => 70,      // 沉浸环绕声 (SVIP)
        "jyeffect" => 60, // 高清环绕声 (VIP/SVIP)
        "hires" => 50,
        "lossless" => 40,
        "exhigh" | "high" => 30, // 极高 320k
        "higher" => 20,          // 较高 192k
        "standard" => 10,
        _ => 0,
    }
}

/// 服务端上报 level → 用户可读档位名（与官方 App 一致）
pub(super) fn netease_level_label(level: &str) -> Option<&'static str> {
    match level {
        "jymaster" => Some("超清母带"),
        "sky" => Some("沉浸环绕声"),
        "jyeffect" => Some("高清环绕声"),
        "hires" => Some("Hi-Res"),
        "lossless" => Some("无损"),
        "exhigh" | "high" => Some("极高"),
        "higher" => Some("较高"),
        "standard" => Some("标准"),
        _ => None,
    }
}

/// 同步任务体：取链是阻塞网络调用（经 blocking 在专用线程池执行）
fn netease_play_task(app: &AppHandle, track: NeteasePlayReq) -> Result<(), String> {
    let state = app.state::<AppState>();
    let music_u = netease_cookie(&state);
    let quality = {
        let conn = state.db.lock();
        super::source_quality(&conn, "netease")
    };
    let quality = super::resolve_quality("netease", &quality);
    let (url, br, ext, delivered_level) =
        crate::netease::song_url(track.id, music_u.as_deref(), &quality)?
            .ok_or_else(|| {
                crate::i18n::pick(
                    "该歌曲暂无可播放链接（可能需要登录，或需要有效 VIP 权益）",
                    "No playable stream URL (login or active VIP membership may be required)",
                )
                .to_string()
            })?;
    // 标签优先用服务端上报的实际交付档位（权益不足会降级：选"超清母带"
    // 可能实际交付无损 flac——此前只查扩展名，flac==flac 就漏报了）
    let quality_label = netease_level_label(&delivered_level)
        .map(|s| s.to_string())
        .unwrap_or_else(|| quality_tag(&ext, br));
    let requested_rank = netease_level_rank(&quality);
    let delivered_rank = if delivered_level.is_empty() {
        requested_rank // 老接口无 level 字段时按请求档对待，不做降档判断
    } else {
        netease_level_rank(&delivered_level)
    };
    if delivered_rank < requested_rank {
        notify_quality_fallback(
            app,
            "网易云",
            &quality,
            &quality_label,
            crate::i18n::pick(
                "账号权益未含该音质或该曲无更高音质",
                "membership doesn't include this quality or no higher tier exists",
            ),
        );
    }
    let info = TrackInfo {
        id: None,
        kind: "netease".into(),
        path: String::new(),
        title: track.title,
        artist: track.artist,
        album: track.album,
        cover: track.cover,
        duration_ms: track.duration_ms,
        nid: Some(track.id),
        qid: None,
        kgid: None,
        quality: Some(quality_label.to_string()),
    };
    let _ = app; // 事件由引擎发出
    super::record_online_play(&state, &info, "", false);
    engine_clone(&state).play_url(url, info)
}

#[tauri::command]
pub async fn netease_status(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let music_u = crate::credentials::get("netease_music_u").unwrap_or_default();
    let nickname = {
        let conn = state.db.lock();
        db::get_setting(&conn, "netease_nickname").unwrap_or_default()
    };
    Ok(json!({
        "loggedIn": !music_u.is_empty(),
        "nickname": nickname,
    }))
}

#[tauri::command]
pub async fn netease_qr_create() -> Result<serde_json::Value, String> {
    let (key, qr) = super::blocking(crate::netease::qr_create).await?;
    Ok(json!({ "key": key, "qr": qr }))
}

#[tauri::command]
pub async fn netease_qr_check(
    state: State<'_, AppState>,
    key: String,
) -> Result<serde_json::Value, String> {
    let r = super::blocking(move || crate::netease::qr_check(&key)).await?;
    if r.status == "success" {
        if let Some(music_u) = r.music_u.clone() {
            super::blocking(move || {
                crate::credentials::set("netease_music_u", &music_u).map_err(|e| {
                    crate::i18n::pick(
                        format!("登录成功但凭据保存失败: {e}"),
                        format!("Signed in, but failed to save credentials: {e}"),
                    )
                })
            })
            .await?;
            let conn = state.db.lock();
            if let Some(nick) = &r.nickname {
                db::set_setting(&conn, "netease_nickname", nick);
            }
            if let Some(uid) = &r.user_id {
                db::set_setting(&conn, "netease_uid", &uid.to_string());
            }
        }
    }
    Ok(json!({
        "status": r.status,
        "nickname": r.nickname,
    }))
}

#[tauri::command]
pub async fn netease_like_list(state: State<'_, AppState>) -> Result<Vec<i64>, String> {
    let music_u = crate::credentials::get("netease_music_u").unwrap_or_default();
    let uid = {
        let conn = state.db.lock();
        db::get_setting(&conn, "netease_uid").unwrap_or_default()
    };
    if uid.is_empty() || music_u.is_empty() {
        return Ok(vec![]);
    }
    let uid: i64 = uid
        .parse()
        .map_err(|_| crate::i18n::pick("账号 ID 无效", "Invalid account ID").to_string())?;
    super::blocking(move || crate::netease::like_list(uid, &music_u)).await
}

#[tauri::command]
pub async fn netease_like(state: State<'_, AppState>, id: i64, like: bool) -> Result<(), String> {
    let music_u = netease_cookie(&state)
        .ok_or_else(|| crate::i18n::pick("未登录网易云账号", "Not signed in to NetEase Cloud"))?;
    super::blocking(move || crate::netease::like(id, like, &music_u)).await
}

#[tauri::command]
pub async fn netease_lyric(state: State<'_, AppState>, id: i64) -> Result<LyricsPayload, String> {
    let music_u = netease_cookie(&state);
    // 歌词近乎静态（含逐字/翻译）：命中缓存免全部网络往返
    let cached = {
        let conn = state.db.lock();
        db::get_lyrics_cache(&conn, "netease", &id.to_string())
    };
    if let Some(json) = cached {
        if let Ok(p) = serde_json::from_str::<LyricsPayload>(&json) {
            return Ok(p);
        }
    }
    // 优先逐字歌词（yrc）：染色推进贴合实际演唱节奏；无则回落行级。
    // 翻译（tlyric）按时间就近合并进行，两种路径都带
    let payload = super::blocking(move || -> Result<LyricsPayload, String> {
        if let Ok(Some(t)) = crate::netease::lyric_yrc(id, music_u.as_deref()) {
            let mut p = lyrics::parse(&t.lrc);
            if p.synced {
                if let Some(tr) = &t.trans {
                    lyrics::attach_translations(&mut p, tr);
                }
                let mut payload = LyricsPayload::new(true, p.lines);
                payload.source = Some("逐字 YRC".into());
                return Ok(payload);
            }
        }
        eprintln!("[netease] id {id} yrc 不可用，回落行级 LRC");
        let t = crate::netease::lyric(id, music_u.as_deref())?;
        let Some(t) = t else {
            return Ok(LyricsPayload::new(false, vec![]));
        };
        let mut p = lyrics::parse(&t.lrc);
        if let Some(tr) = &t.trans {
            lyrics::attach_translations(&mut p, tr);
        }
        let mut payload = LyricsPayload::new(p.synced, p.lines);
        if p.synced {
            payload.source = Some("行级 LRC".into());
        }
        Ok(payload)
    })
    .await?;
    if !payload.lines.is_empty() {
        // 空结果不缓存：瞬时网络失败不至于把“无歌词”固化
        if let Ok(json) = serde_json::to_string(&payload) {
            let conn = state.db.lock();
            db::set_lyrics_cache(&conn, "netease", &id.to_string(), &json);
        }
    }
    Ok(payload)
}

#[tauri::command]
pub async fn netease_logout(state: State<'_, AppState>) -> Result<(), String> {
    {
        let conn = state.db.lock();
        db::set_setting(&conn, "netease_nickname", "");
        db::set_setting(&conn, "netease_uid", "");
    }
    super::blocking(|| {
        crate::credentials::clear("netease_music_u");
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn netease_toplists() -> Result<serde_json::Value, String> {
    let toplists = super::blocking(crate::netease::toplists).await?;
    Ok(json!({ "toplists": toplists }))
}

/// 榜单曲目（榜单 ID 即歌单 ID，明文 v6 匿名可拉；登录后按权益取播放链接）
#[tauri::command]
pub async fn netease_toplist_tracks(
    state: State<'_, AppState>,
    top_id: i64,
    page: Option<i64>,
) -> Result<serde_json::Value, String> {
    let music_u = netease_cookie(&state).unwrap_or_default();
    let page = page.unwrap_or(1).clamp(1, 10_000);
    let pagesize = 100i64;
    // 榜单内容分钟级稳定：全量结果走 5 分钟缓存，翻页只是内存切片
    let all =
        super::blocking(move || crate::netease::playlist_tracks_cached(top_id, &music_u)).await?;
    let start = ((page - 1) * pagesize) as usize;
    let songs = if start < all.len() {
        all[start..((start + pagesize as usize).min(all.len()))].to_vec()
    } else {
        Vec::new()
    };
    Ok(json!({ "songs": songs, "hasMore": (start + songs.len()) < all.len() }))
}

#[tauri::command]
pub async fn netease_random_playlist(
    state: State<'_, AppState>,
) -> Result<crate::netease::NetRandomPlaylist, String> {
    let music_u = netease_cookie(&state).unwrap_or_default();
    super::blocking(move || crate::netease::random_playlist(&music_u)).await
}

#[tauri::command]
pub async fn netease_daily_recommend(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let music_u = netease_cookie(&state).ok_or_else(|| {
        crate::i18n::pick("请先登录网易云账号", "Please sign in to NetEase Cloud first")
    })?;
    let songs = super::blocking(move || crate::netease::daily_recommend(&music_u)).await?;
    Ok(json!({ "songs": songs }))
}

#[tauri::command]
pub async fn netease_personal_fm(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let music_u = netease_cookie(&state).ok_or_else(|| {
        crate::i18n::pick("请先登录网易云账号", "Please sign in to NetEase Cloud first")
    })?;
    let songs = super::blocking(move || crate::netease::personal_fm(&music_u)).await?;
    Ok(json!({ "songs": songs }))
}
#[tauri::command]
pub async fn netease_user_playlists(
    app: AppHandle,
) -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    let task_app = app.clone();
    super::blocking(move || netease_user_playlists_task(&task_app)).await
}

/// 同步任务体：uid 解析与歌单拉取都是阻塞网络调用
fn netease_user_playlists_task(
    app: &AppHandle,
) -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    let state = app.state::<AppState>();
    let (uid, music_u) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "netease_uid").unwrap_or_default(),
            crate::credentials::get("netease_music_u").unwrap_or_default(),
        )
    };
    if music_u.is_empty() {
        return Err(crate::i18n::pick("未登录网易云账号", "Not signed in to NetEase Cloud").into());
    }
    // 每次都以登录态解析 uid：旧 uid 只作解析失败时的兜底——
    // 登出换账号后残留的旧 uid 曾被优先沿用，查到的是上一个账号的歌单。
    // 解析失败时透传真实错误（网络抖动不该被报成“账号 ID 无效”）
    let uid: i64 = match crate::netease::resolve_uid(&music_u) {
        Ok(resolved) => {
            let conn = state.db.lock();
            db::set_setting(&conn, "netease_uid", &resolved.to_string());
            resolved
        }
        Err(e) => {
            if uid.is_empty() {
                return Err(e);
            }
            uid.parse()
                .map_err(|_| crate::i18n::pick("账号 ID 无效", "Invalid account ID").to_string())?
        }
    };
    crate::netease::user_playlists(uid, &music_u)
}

/// 导入网易云歌单：查找/合并/创建本地播放列表并写入在线条目（播放时按权益取链接）。
/// 已导入过的（按远程歌单 id 匹配，旧数据退化同名匹配）合并进已有列表：
/// 已有条目去重跳过、本地顺序与手动加的歌不动，新歌追加到末尾。
/// 返回 (本地播放列表 id, 本次实际新增条数)
#[tauri::command]
pub async fn netease_import_playlist(
    app: AppHandle,
    remote_pid: i64, // 网易云歌单 ID
    name: String,    // 歌单名（前端传入；新建/同名匹配用）
) -> Result<(i64, i64), String> {
    let task_app = app.clone();
    super::blocking(move || netease_import_playlist_task(&task_app, remote_pid, name)).await
}

/// 同步任务体：歌单拉取是阻塞网络调用（经 blocking 在专用线程池执行）
fn netease_import_playlist_task(
    app: &AppHandle,
    remote_pid: i64,
    name: String,
) -> Result<(i64, i64), String> {
    let state = app.state::<AppState>();
    let music_u = crate::credentials::get("netease_music_u").unwrap_or_default();
    let songs = crate::netease::playlist_tracks(remote_pid, &music_u)?;
    let rows: Vec<super::playlists::OnlineTrackRow> = songs
        .iter()
        .map(|t| super::playlists::OnlineTrackRow {
            rid: t.id.to_string(),
            title: t.name.clone(),
            artist: t.artist_str(),
            album: t.album_name(),
            cover: t.cover_url().unwrap_or_default(),
            duration_ms: t.duration_ms(),
            media_mid: String::new(),
            // fee: 1=VIP 曲、4=需购买专辑，两者免费账号都拿不到链接
            vip: t.fee == 1 || t.fee == 4,
        })
        .collect();
    let (list_id, added) = {
        let conn = state.db.lock();
        super::playlists::import_online_tracks(
            &conn,
            "netease",
            &remote_pid.to_string(),
            &name,
            &rows,
        )?
    };
    Ok((list_id, added))
}
