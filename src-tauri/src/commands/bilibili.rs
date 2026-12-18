//! B 站：扫码登录 / 字幕歌词 / UP 主空间 / 收藏夹 / 合集 / 视频解析 / 播放

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;

use crate::AppState;

use super::engine_clone;
/// 解析 B 站视频（链接 / BV 号 / av 号 / b23.tv 短链）并加入在线音源列表：
/// 多P视频每个分P各加一条，已存在的自动跳过。返回本次实际新增条数。
#[tauri::command]
pub async fn bilibili_add(app: AppHandle, input: String) -> Result<usize, String> {
    super::blocking(move || {
        let rows = crate::bilibili::resolve_pages(&input)?;
        let state = app.state::<AppState>();
        let conn = state.db.lock();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let mut added = 0usize;
        for (url, title) in &rows {
            let dup = tx
                .query_row(
                    "SELECT 1 FROM sources WHERE url = ?1",
                    rusqlite::params![url],
                    |_| Ok(()),
                )
                .is_ok();
            if dup {
                continue;
            }
            db::add_source(&tx, url, title)?;
            added += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(added)
    })
    .await
}

#[tauri::command]
pub async fn bilibili_qr_create() -> Result<serde_json::Value, String> {
    let (key, qr) = super::blocking(crate::bilibili::login_qr_create).await?;
    Ok(json!({ "key": key, "qr": qr }))
}

#[tauri::command]
pub async fn bilibili_qr_check(
    state: State<'_, AppState>,
    key: String,
) -> Result<serde_json::Value, String> {
    let r = super::blocking(move || crate::bilibili::login_qr_check(&key)).await?;
    if r.status == "success" {
        if let Some(c) = r.cookies.clone() {
            super::blocking(move || {
                crate::credentials::set("bili_sessdata", &c.sessdata)?;
                crate::credentials::set("bili_buvid3", &c.buvid3)
            })
            .await?;
            if let Some(nick) = &r.nickname {
                let conn = state.db.lock();
                db::set_setting(&conn, "bili_nickname", nick);
            }
        }
    }
    Ok(json!({ "status": r.status, "nickname": r.nickname }))
}

#[tauri::command]
pub async fn bilibili_status(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let sessdata = crate::credentials::get("bili_sessdata").unwrap_or_default();
    let nickname = {
        let conn = state.db.lock();
        db::get_setting(&conn, "bili_nickname").unwrap_or_default()
    };
    Ok(json!({
        "loggedIn": !sessdata.is_empty(),
        "nickname": nickname,
    }))
}

#[tauri::command]
pub async fn bilibili_logout(state: State<'_, AppState>) -> Result<(), String> {
    super::blocking(|| {
        crate::credentials::clear("bili_sessdata");
        crate::credentials::clear("bili_buvid3");
        Ok(())
    })
    .await?;
    let conn = state.db.lock();
    db::set_setting(&conn, "bili_nickname", "");
    Ok(())
}

/// B 站字幕歌词：rid = "BVxxx-cid"。字幕列表需登录（SESSDATA），
/// 未登录返回无歌词（字幕接口匿名一律为空列表）。
#[tauri::command]
pub async fn bilibili_lyric(rid: String) -> Result<crate::models::LyricsPayload, String> {
    super::blocking(move || {
        let sessdata = crate::credentials::get("bili_sessdata").unwrap_or_default();
        let buvid3 = crate::credentials::get("bili_buvid3").unwrap_or_default();
        crate::bilibili::cached_lyric_fetch(&rid, &sessdata, &buvid3)
    })
    .await
}

// ---------- B 站 UP 主空间 ----------

use crate::provider_auth::{
    bili_cookies_opt as bili_cookies_opt_blocking, bili_cookies_req as bili_cookies_req_blocking,
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliSpaceItem {
    rid: String,
    title: String,
    artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    mid: Option<String>,
    cover: String,
    duration_ms: u64,
    play: u64,
    created: i64,
}

fn space_items(rows: Vec<crate::bilibili::SpaceVideo>, up: &str) -> Vec<BiliSpaceItem> {
    rows.into_iter()
        .map(|v| BiliSpaceItem {
            rid: v.bvid.clone(),
            title: v.title,
            artist: if up.is_empty() {
                crate::i18n::pick("哔哩哔哩", "Bilibili").into()
            } else {
                up.to_string()
            },
            mid: None,
            cover: v.cover,
            duration_ms: v.duration_ms,
            play: v.play,
            created: v.created,
        })
        .collect()
}

/// B 站关键词搜索视频（WBI 签名，匿名可用；order: totalrank|click|pubdate|stow）
#[tauri::command]
pub async fn bilibili_search(
    keyword: String,
    order: Option<String>,
    page: Option<i64>,
) -> Result<serde_json::Value, String> {
    let ord = order.unwrap_or_else(|| "totalrank".into());
    let pn = page.unwrap_or(1).clamp(1, 50) as u32;
    let (rows, total, has_more) = super::blocking(move || {
        let c = bili_cookies_opt_blocking();
        crate::bilibili::search_videos(&keyword, &ord, pn, c.as_ref())
    })
    .await?;
    let items: Vec<BiliSpaceItem> = rows
        .into_iter()
        .map(|v| BiliSpaceItem {
            rid: v.bvid,
            title: v.title,
            artist: if v.artist.is_empty() {
                crate::i18n::pick("哔哩哔哩", "Bilibili").into()
            } else {
                v.artist
            },
            mid: if v.mid.is_empty() { None } else { Some(v.mid) },
            cover: v.cover,
            duration_ms: v.duration_ms,
            play: v.play,
            created: v.created,
        })
        .collect();
    Ok(json!({
        "total": total,
        "hasMore": has_more,
        "items": items,
    }))
}

/// UP 主信息 + 投稿列表第一页（order: pubdate|click|stow，服务端全量排序）+ 合集列表
#[tauri::command]
pub async fn bilibili_space(input: String, order: String) -> Result<serde_json::Value, String> {
    let mid = crate::bilibili::parse_space(&input)?;
    let mid2 = mid.clone();
    let (name, face, fans, card_total, rows, list_total, has_more, seasons) =
        super::blocking(move || -> Result<_, String> {
            let c = bili_cookies_opt_blocking();
            let (name, face, fans, card_total) = crate::bilibili::space_card(&mid2)?;
            let (rows, list_total, has_more) =
                crate::bilibili::space_videos(&mid2, &order, 1, c.as_ref())?;
            let seasons = crate::bilibili::space_seasons(&mid2, c.as_ref()).unwrap_or_default();
            Ok((
                name, face, fans, card_total, rows, list_total, has_more, seasons,
            ))
        })
        .await?;
    let total = if list_total > 0 {
        list_total
    } else {
        card_total
    };
    Ok(json!({
        "mid": mid,
        "name": name,
        "face": face,
        "fans": fans,
        "total": total,
        "hasMore": has_more,
        "items": space_items(rows, &name),
        "collections": seasons,
    }))
}

/// UP 主投稿列表翻页
#[tauri::command]
pub async fn bilibili_space_more(
    mid: String,
    order: String,
    pn: i64,
) -> Result<serde_json::Value, String> {
    let pn = pn.max(1) as u32;
    let (rows, list_total, has_more, name, _face, _fans, card_total) =
        super::blocking(move || -> Result<_, String> {
            let c = bili_cookies_opt_blocking();
            let (rows, list_total, has_more) =
                crate::bilibili::space_videos(&mid, &order, pn, c.as_ref())?;
            let (name, _face, _fans, card_total) = crate::bilibili::space_card(&mid)?;
            Ok((rows, list_total, has_more, name, _face, _fans, card_total))
        })
        .await?;
    let total = if list_total > 0 {
        list_total
    } else {
        card_total
    };
    Ok(json!({
        "total": total,
        "hasMore": has_more,
        "items": space_items(rows, &name),
    }))
}

/// 登录用户创建的收藏夹列表（需 B 站登录；私密收藏夹一并可见）
#[tauri::command]
pub async fn bilibili_fav_folders() -> Result<serde_json::Value, String> {
    let (user, folders) = super::blocking(move || {
        let c = bili_cookies_req_blocking()?;
        crate::bilibili::fav_folders(&c)
    })
    .await?;
    Ok(json!({
        "folders": folders,
        "name": user.uname,
        "face": user.face,
    }))
}

/// 收藏夹内容列表（media_id + 页码；分页逻辑同合集）
#[tauri::command]
pub async fn bilibili_fav_list(media_id: i64, pn: i64) -> Result<serde_json::Value, String> {
    let pn = pn.max(1) as u32;
    let (rows, total, has_more) = super::blocking(move || {
        let c = bili_cookies_req_blocking()?;
        crate::bilibili::fav_folder_videos(media_id, pn, &c)
    })
    .await?;
    Ok(json!({
        "total": total,
        "hasMore": has_more,
        "items": space_items(rows, ""),
    }))
}

/// 合集 / 系列视频列表第一页
#[tauri::command]
pub async fn bilibili_space_collection(
    mid: String,
    id: i64,
    kind: String,
) -> Result<serde_json::Value, String> {
    let (rows, total, has_more) = super::blocking(move || -> Result<_, String> {
        match kind.as_str() {
            "season" => {
                let c = bili_cookies_opt_blocking();
                crate::bilibili::space_season_archives(&mid, id, 1, c.as_ref())
            }
            "fav" => {
                let sess = bili_cookies_req_blocking()?;
                crate::bilibili::fav_folder_videos(id, 1, &sess)
            }
            _ => {
                let c = bili_cookies_opt_blocking();
                crate::bilibili::space_series_archives(&mid, id, 1, c.as_ref())
            }
        }
    })
    .await?;
    Ok(json!({
        "total": total,
        "hasMore": has_more,
        "items": space_items(rows, ""),
    }))
}

/// 合集 / 系列视频翻页
#[tauri::command]
pub async fn bilibili_space_collection_more(
    mid: String,
    id: i64,
    kind: String,
    pn: i64,
) -> Result<serde_json::Value, String> {
    let pn = pn.max(1) as u32;
    let (rows, total, has_more) = super::blocking(move || -> Result<_, String> {
        match kind.as_str() {
            "season" => {
                let c = bili_cookies_opt_blocking();
                crate::bilibili::space_season_archives(&mid, id, pn, c.as_ref())
            }
            "fav" => {
                let sess = bili_cookies_req_blocking()?;
                crate::bilibili::fav_folder_videos(id, pn, &sess)
            }
            _ => {
                let c = bili_cookies_opt_blocking();
                crate::bilibili::space_series_archives(&mid, id, pn, c.as_ref())
            }
        }
    })
    .await?;
    Ok(json!({
        "total": total,
        "hasMore": has_more,
        "items": space_items(rows, ""),
    }))
}

/// 解析单个 B 站视频（当前结果展示，不落库）：每分P一条，rid = "BVxxx-cid"
#[tauri::command]
pub async fn bilibili_video_info(input: String) -> Result<Vec<BiliSpaceItem>, String> {
    let rows = super::blocking(move || crate::bilibili::video_rows(&input)).await?;
    Ok(rows
        .into_iter()
        .map(|(rid, title, artist, cover, duration_ms)| BiliSpaceItem {
            rid,
            title,
            artist,
            mid: None,
            cover,
            duration_ms,
            play: 0,
            created: 0,
        })
        .collect())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliPlayReq {
    /// "BVxxx-cid"（与喜欢/播放列表条目的 onlineId 一致）
    pub rid: String,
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

/// 播放 B 站曲目（我喜欢/播放列表/最近播放入口）：元数据由前端条目提供，
/// 后端只负责解析音频直链并记录最近播放。
#[tauri::command]
pub async fn bilibili_play(app: AppHandle, request_id: u64, track: BiliPlayReq) -> Result<(), String> {
    super::resolve_play(app, request_id, move |app| {
        bilibili_play_task(app, request_id, track)
    }).await
}

/// 同步任务体：音频直链解析是阻塞网络调用（经 blocking 在专用线程池执行）
fn bilibili_play_task(app: &AppHandle, request_id: u64, track: BiliPlayReq) -> Result<(), String> {
    let state = app.state::<AppState>();
    let (bvid, cid) = crate::bilibili::parse_rid(&track.rid)?;
    // 登录态取流：大会员专稿/付费音频与更高音质；未登录时 cookies 无 SESSDATA，
    // fetch_audio 内部自动走匿名通道
    let c = bili_cookies_opt_blocking();
    let (audio_url, quality) = crate::bilibili::audio_stream(&bvid, cid, c.as_ref())?;
    // 字幕与音频并行预取：开播时歌词缓存已就绪
    crate::bilibili::spawn_lyric_warmup(track.rid.clone());
    let info = TrackInfo {
        preload_index: None,
        id: None,
        kind: "bilibili".into(),
        path: String::new(),
        title: track.title,
        artist: track.artist,
        album: track.album,
        cover: track.cover,
        duration_ms: track.duration_ms,
        nid: None,
        qid: Some(track.rid),
        kgid: None,
        quality: Some(quality),
    };
    engine_clone(&state).check_request(request_id)?;
    super::record_online_play(&state, &info, "", false);
    engine_clone(&state).play_url(request_id, audio_url, info)
}
