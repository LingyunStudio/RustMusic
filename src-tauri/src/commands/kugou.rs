//! 酷狗音乐：搜索 / 播放取链 / 扫码登录 / 歌词 / 榜单歌单广场

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;
use crate::lyrics;
use crate::models::LyricsPayload;
use crate::AppState;

use super::{engine_clone, notify_quality_fallback};
/// 酷狗存档行（最近播放/收藏/歌单）只落库了 128 hash：按标题反查各档
/// 质量 hash 补齐，否则 HQ/无损音质会静默塌缩到标准
#[allow(dead_code)]
pub(crate) fn kugou_hashes_enriched(
    hash: &str,
    title: &str,
    artist: &str,
    hq_hash: &str,
    sq_hash: &str,
    super_hash: &str,
) -> (String, String, String) {
    crate::kugou::enrich_hashes(hash, title, artist, hq_hash, sq_hash, super_hash)
}
// ---------- 酷狗音乐在线曲库（搜索/播放匿名；VIP 曲目需扫码登录） ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KgPlayReq {
    pub hash: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// 搜索结果里的付费标志，用于播放失败分类
    #[serde(default)]
    pub vip: bool,
    /// 专辑音频 ID / 专辑 ID / 各音质 hash：登录后按音质取链接用，
    /// 旧收藏条目可缺省（serde default）
    #[serde(default)]
    pub album_audio_id: u64,
    #[serde(default)]
    pub album_id: u64,
    #[serde(default)]
    pub hq_hash: String,
    #[serde(default)]
    pub sq_hash: String,
    #[serde(default)]
    pub super_hash: String,
}

/// 酷狗登录凭证（token + userid），未登录为空串
fn kg_credential(state: &State<AppState>) -> (String, String) {
    let conn = state.db.lock();
    (
        crate::credentials::get("kg_token").unwrap_or_default(),
        db::get_setting(&conn, "kg_userid").unwrap_or_default(),
    )
}

/// 调用酷狗接口前的统一准备：注入登录账号与持久化的注册 dfid。
/// dfid 缺失时（首次）触发设备注册并持久化——匿名随机 dfid 会被风控拦截。
pub(crate) fn kg_prepare(state: &State<AppState>) -> (String, String) {
    let (token, userid) = kg_credential(state);
    crate::kugou::set_account(&token, &userid);
    // mid 与 dfid 服务端绑定校验，必须成对持久化、成对注入
    let (mid, dfid) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "kg_mid").unwrap_or_default(),
            db::get_setting(&conn, "kg_dfid").unwrap_or_default(),
        )
    };
    if mid.is_empty() || dfid.is_empty() {
        // 进程内可能已有可用 pair（gateway 请求路径触发过注册）：同步落库
        let cached = crate::kugou::current_dfid();
        if !cached.is_empty() {
            let m = crate::kugou::current_mid();
            let conn = state.db.lock();
            db::set_setting(&conn, "kg_mid", &m);
            db::set_setting(&conn, "kg_dfid", &cached);
        } else {
            match crate::kugou::register_dev() {
                Ok(d) => {
                    let m = crate::kugou::current_mid();
                    let conn = state.db.lock();
                    db::set_setting(&conn, "kg_mid", &m);
                    db::set_setting(&conn, "kg_dfid", &d);
                }
                Err(e) => eprintln!("[kugou] register_dev 失败: {e}"),
            }
        }
    } else {
        crate::kugou::set_device(&mid, &dfid);
    }
    (token, userid)
}

#[tauri::command]
pub async fn kugou_search(keyword: String, page: Option<i64>) -> Result<serde_json::Value, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    let songs = super::blocking(move || crate::kugou::search(&keyword, page)).await?;
    Ok(json!({ "songs": songs }))
}

#[tauri::command]
pub async fn kugou_search_suggest(
    keyword: String,
) -> Result<crate::models::OnlineSearchSuggest, String> {
    super::blocking(move || crate::kugou::search_suggest(&keyword)).await
}

#[tauri::command]
pub async fn kugou_search_typed(
    keyword: String,
    search_type: String,
    page: Option<i64>,
) -> Result<crate::kugou::KgTypedSearchResult, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    super::blocking(move || crate::kugou::search_typed(&keyword, &search_type, page)).await
}

#[tauri::command]
pub async fn kugou_singer_tracks(
    singer_id: u64,
    page: Option<i64>,
) -> Result<crate::kugou::KgCollectionDetail, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    super::blocking(move || crate::kugou::singer_tracks(singer_id, page)).await
}

#[tauri::command]
pub async fn kugou_album_tracks(
    album_id: u64,
    page: Option<i64>,
) -> Result<crate::kugou::KgCollectionDetail, String> {
    let page = page.unwrap_or(1).clamp(1, 10_000);
    super::blocking(move || crate::kugou::album_tracks(album_id, page)).await
}

#[tauri::command]
pub async fn kugou_play(app: AppHandle, track: KgPlayReq) -> Result<(), String> {
    let task_app = app.clone();
    super::blocking(move || kugou_play_task(&task_app, track)).await
}

/// 同步任务体：kg_prepare（可能触发设备注册）与取链都是阻塞网络调用
fn kugou_play_task(app: &AppHandle, track: KgPlayReq) -> Result<(), String> {
    let state = app.state::<AppState>();
    let quality = {
        let conn = state.db.lock();
        let q = super::source_quality(&conn, "kugou");
        super::resolve_quality("kugou", &q)
    };
    let (token, userid) = kg_prepare(&state);
    let before_dfid = crate::kugou::current_dfid();
    // song_url 内部在已登录时会按精确 hash 调一次 /v2/get_res_privilege/lite 补全各档
    // 音质 hash 与 album_audio_id，无需在此额外串行跑 1~3 次关键词搜索反查
    let url_res = crate::kugou::song_url(
        &track.hash,
        track.album_audio_id,
        track.album_id,
        &track.hq_hash,
        &track.sq_hash,
        &track.super_hash,
        track.vip,
        &token,
        &userid,
        &quality,
    );
    // 若 20028 风控触发了 re_register 换新设备，同步持久化新 (mid, dfid) 回库
    let after_dfid = crate::kugou::current_dfid();
    if !after_dfid.is_empty() && after_dfid != before_dfid {
        let after_mid = crate::kugou::current_mid();
        let conn = state.db.lock();
        db::set_setting(&conn, "kg_mid", &after_mid);
        db::set_setting(&conn, "kg_dfid", &after_dfid);
    }
    let (url, _ext, quality_label) = url_res?;
    let fallback_reason = if token.is_empty() {
        crate::i18n::pick(
            "酷狗未登录，匿名通道仅提供标准音质",
            "KuGou not signed in; guest access provides Standard quality only",
        )
        .to_string()
    } else if matches!(
        quality.as_str(),
        "viper_tape" | "master" | "viper_atmos" | "viper_clear" | "hires"
    ) {
        match crate::kugou::last_hires_error() {
            Some(e) => crate::i18n::pick(
                format!("高阶音质请求被服务端拒绝（{e}），已自动回退"),
                format!("High-tier quality rejected by server ({e}); downgraded automatically"),
            ),
            None => crate::i18n::pick(
                "该曲无对应全景声/母带版本，已为你播放最佳可用音质",
                "No Spatial/Master version available; playing best available quality",
            )
            .to_string(),
        }
    } else {
        crate::i18n::pick(
            "账号权益或曲目音源限制了更高音质",
            "membership or track source limits higher quality",
        )
        .to_string()
    };
    notify_quality_fallback(app, "酷狗", &quality, &quality_label, &fallback_reason);
    // 封面：数据库存的完整 URL 优先（收藏/最近播放已入库），缺失用搜索带的
    let cover = {
        let conn = state.db.lock();
        db::get_online_cover(&conn, "kugou", &track.hash).unwrap_or_default()
    };
    let cover = if cover.is_empty() {
        track.cover.clone()
    } else {
        cover
    };
    let info = TrackInfo {
        id: None,
        kind: "kugou".into(),
        path: String::new(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        cover: cover.clone(),
        duration_ms: track.duration_ms,
        nid: None,
        qid: None,
        kgid: Some(track.hash.clone()),
        quality: Some(quality_label.to_string()),
    };
    // 记录到“最近播放”（在线曲目元数据轻量入库；album_audio_id 存入
    // media_mid 列，恢复播放时能带全取链接参数）
    super::record_online_play(&state, &info, &track.album_audio_id.to_string(), track.vip);
    engine_clone(&state).play_url(url, info)
}

#[tauri::command]
pub async fn kugou_lyric(
    state: State<'_, AppState>,
    hash: String,
) -> Result<LyricsPayload, String> {
    // 歌词近乎静态（含逐字 + KRC 官方译文）：使用 "kugou2" 命名空间自动刷新旧版无译文缓存
    let cached = {
        let conn = state.db.lock();
        db::get_lyrics_cache(&conn, "kugou2", &hash)
    };
    if let Some(json) = cached {
        if let Ok(p) = serde_json::from_str::<LyricsPayload>(&json) {
            return Ok(p);
        }
    }
    let res = super::blocking({
        let hash = hash.clone();
        move || crate::kugou::lyric(&hash)
    })
    .await?;
    let Some(kl) = res else {
        return Ok(LyricsPayload::new(false, vec![]));
    };
    if kl.lrc.is_empty() {
        return Ok(LyricsPayload::new(false, vec![]));
    }
    let mut p = lyrics::parse(&kl.lrc);
    if let Some(trans_lines) = &kl.trans_lines {
        lyrics::attach_translation_lines(&mut p, trans_lines);
    }
    // KRC 通道成功与否由 kugou::lyric 内部落 stderr 日志；来源按解析结果区分
    let word_level = p.lines.iter().any(|l| l.words.is_some());
    let mut payload = LyricsPayload::new(p.synced, p.lines);
    if p.synced {
        payload.source = Some(
            if word_level {
                "逐字 KRC"
            } else {
                "行级 LRC"
            }
            .into(),
        );
    }
    if !payload.lines.is_empty() {
        if let Ok(json) = serde_json::to_string(&payload) {
            let conn = state.db.lock();
            db::set_lyrics_cache(&conn, "kugou2", &hash, &json);
        }
    }
    Ok(payload)
}

// ---------- 酷狗扫码登录 ----------

#[tauri::command]
pub async fn kugou_qr_create() -> Result<serde_json::Value, String> {
    let (key, qr) = super::blocking(crate::kugou::qr_create).await?;
    Ok(json!({ "key": key, "qr": qr }))
}

#[tauri::command]
pub async fn kugou_qr_check(
    state: State<'_, AppState>,
    key: String,
) -> Result<serde_json::Value, String> {
    let r = super::blocking(move || crate::kugou::qr_check(&key)).await?;
    if r.status == "success" {
        if let (Some(token), Some(userid)) = (r.token.clone(), r.userid.clone()) {
            crate::kugou::set_account(&token, &userid);
            super::blocking(move || {
                crate::credentials::set("kg_token", &token).map_err(|e| {
                    crate::i18n::pick(
                        format!("登录成功但凭据保存失败: {e}"),
                        format!("Signed in, but failed to save credentials: {e}"),
                    )
                })
            })
            .await?;
            let conn = state.db.lock();
            db::set_setting(&conn, "kg_userid", &userid);
            if let Some(nick) = &r.nickname {
                db::set_setting(&conn, "kg_nickname", nick);
            }
            if let Some(vt) = r.vip_type {
                db::set_setting(&conn, "kg_vip_type", &vt.to_string());
            }
        }
    }
    Ok(json!({ "status": r.status, "nickname": r.nickname }))
}

#[tauri::command]
pub async fn kugou_status(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let token = crate::credentials::get("kg_token").unwrap_or_default();
    let nickname = {
        let conn = state.db.lock();
        db::get_setting(&conn, "kg_nickname").unwrap_or_default()
    };
    Ok(json!({ "loggedIn": !token.is_empty(), "nickname": nickname }))
}

#[tauri::command]
pub async fn kugou_logout(state: State<'_, AppState>) -> Result<(), String> {
    {
        let conn = state.db.lock();
        db::set_setting(&conn, "kg_userid", "");
        db::set_setting(&conn, "kg_nickname", "");
        db::set_setting(&conn, "kg_vip_type", "");
    }
    crate::kugou::set_account("", "");
    super::blocking(|| {
        crate::credentials::clear("kg_token");
        Ok(())
    })
    .await
}

// ---------- 酷狗榜单 / 歌单广场（匿名） ----------

#[tauri::command]
pub async fn kugou_toplists() -> Result<serde_json::Value, String> {
    let toplists = super::blocking(crate::kugou::toplists).await?;
    Ok(json!({ "toplists": toplists }))
}

#[tauri::command]
pub async fn kugou_toplist_tracks(
    app: AppHandle,
    top_id: i64,
    page: Option<i64>,
) -> Result<serde_json::Value, String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let _ = kg_prepare(&state);
        let page = page.unwrap_or(1).max(1);
        let songs = crate::kugou::toplist_tracks(top_id, page)?;
        Ok(json!({ "songs": songs, "hasMore": songs.len() as i64 >= 90 }))
    })
    .await
}

#[tauri::command]
pub async fn kugou_random_playlist(
    app: AppHandle,
) -> Result<crate::kugou::KgPublicPlaylist, String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let _ = kg_prepare(&state);
        crate::kugou::random_playlist()
    })
    .await
}

#[tauri::command]
pub async fn kugou_playlist_tracks(
    app: AppHandle,
    id: String,
) -> Result<crate::kugou::KgPublicPlaylist, String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let _ = kg_prepare(&state);
        if let Some(sid_str) = id.strip_prefix("sid:") {
            let sid = sid_str
                .parse::<u64>()
                .map_err(|_| crate::i18n::pick("无效酷狗歌单 ID", "Invalid KuGou playlist ID").to_string())?;
            return crate::kugou::special_tracks(sid);
        }
        crate::kugou::playlist_tracks(&id)
    })
    .await
}

/// 酷狗账号下的自建/收藏歌单（需扫码登录）
#[tauri::command]
pub async fn kugou_user_playlists(
    app: AppHandle,
) -> Result<Vec<crate::kugou::KgUserPlaylist>, String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let (token, userid) = kg_prepare(&state);
        crate::kugou::user_playlists(&token, &userid)
    })
    .await
}

/// 酷狗公开歌单导入为本地播放列表（匿名可拉，无需登录）
#[tauri::command]
pub async fn kugou_import_playlist(
    app: AppHandle,
    remote_pid: String,
    name: String,
) -> Result<(i64, i64), String> {
    let task_app = app.clone();
    super::blocking(move || {
        let state = task_app.state::<AppState>();
        let _ = kg_prepare(&state);
        let songs = if let Some(sid_str) = remote_pid.strip_prefix("sid:") {
            let sid = sid_str
                .parse::<u64>()
                .map_err(|_| crate::i18n::pick("无效酷狗歌单 ID", "Invalid KuGou playlist ID").to_string())?;
            crate::kugou::special_tracks(sid)?
        } else {
            crate::kugou::playlist_tracks(&remote_pid)?
        };
        let rows: Vec<super::playlists::OnlineTrackRow> = songs
            .songs
            .iter()
            .map(|t| super::playlists::OnlineTrackRow {
                rid: t.id.clone(),
                title: t.name.clone(),
                artist: t.singer.clone(),
                album: t.album.clone(),
                cover: t.cover.clone(),
                duration_ms: t.duration_ms as i64,
                media_mid: t.album_audio_id.to_string(),
                vip: t.vip,
            })
            .collect();
        let (list_id, added) = {
            let conn = state.db.lock();
            super::playlists::import_online_tracks(&conn, "kugou", &remote_pid, &name, &rows)?
        };
        Ok((list_id, added))
    })
    .await
}
