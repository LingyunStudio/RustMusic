//! Navidrome（Subsonic 兼容，密码存凭据管理器）

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;
use crate::AppState;

use super::engine_clone;
// ---------- Navidrome（Subsonic 兼容，密码存凭据管理器） ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NdSaveReq {
    pub server: String,
    pub username: String,
    pub password: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NdPlayReq {
    pub id: String,
    #[serde(default)]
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

#[tauri::command]
pub async fn navidrome_save(state: State<'_, AppState>, req: NdSaveReq) -> Result<(), String> {
    let server = crate::navidrome::norm_base(&req.server);
    let username = req.username.trim().to_string();
    if server.is_empty() || username.is_empty() || req.password.is_empty() {
        return Err(crate::i18n::pick(
            "服务器地址、用户名、密码均不能为空",
            "Server URL, username, and password are all required",
        )
        .into());
    }
    // 先验证再落凭据（ping 为网络调用、keyring 为阻塞 IO，统一进阻塞线程池）
    let password = req.password.clone();
    let (server2, username2) = (server.clone(), username.clone());
    super::blocking(move || -> Result<(), String> {
        crate::navidrome::ping(&server2, &username2, &password)?;
        crate::navidrome::save_password(&server2, &username2, &password)
    })
    .await?;
    // 非秘密的连接信息存设置库（供播放/下载时读取）
    let conn = state.db.lock();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    db::save_setting(&tx, "navidrome_server", &server)?;
    db::save_setting(&tx, "navidrome_username", &username)?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn navidrome_connect(server: String, username: String) -> Result<(), String> {
    let server = crate::navidrome::norm_base(&server);
    // 从凭据管理器读已存密码再 ping：此前传空密码，任何配置了密码的服务器
    // 都必然 subsonic error 40（token = md5("" + salt) 永远不对）
    super::blocking(move || -> Result<(), String> {
        let pw = crate::navidrome::get_password_pub(&server, &username)?;
        crate::navidrome::ping(&server, &username, &pw)
    })
    .await
    .map_err(|e| {
        crate::i18n::pick(
            format!("连接失败：{e}（请检查服务器地址或重新保存密码）"),
            format!("Connection failed: {e} (check server URL or re-save password)"),
        )
    })
}

#[tauri::command]
pub async fn navidrome_forget(
    state: State<'_, AppState>,
    server: String,
    username: String,
) -> Result<(), String> {
    let norm = crate::navidrome::norm_base(&server);
    let user = username.clone();
    super::blocking(move || crate::navidrome::delete_password(&norm, &user)).await?;
    let conn = state.db.lock();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    db::save_setting(&tx, "navidrome_server", "")?;
    db::save_setting(&tx, "navidrome_username", "")?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn navidrome_search(
    state: State<'_, AppState>,
    server: String,
    username: String,
    query: String,
) -> Result<Vec<crate::navidrome::NdSong>, String> {
    let (saved_server, saved_user) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
            db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
        )
    };
    let server = if server.is_empty() {
        saved_server
    } else {
        server
    };
    let username = if username.is_empty() {
        saved_user
    } else {
        username
    };
    super::blocking(move || crate::navidrome::search_songs(&server, &username, &query)).await
}

#[tauri::command]
pub async fn navidrome_albums(
    state: State<'_, AppState>,
    server: String,
    username: String,
) -> Result<Vec<crate::navidrome::NdAlbum>, String> {
    let (saved_server, saved_user) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
            db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
        )
    };
    let server = if server.is_empty() {
        saved_server
    } else {
        server
    };
    let username = if username.is_empty() {
        saved_user
    } else {
        username
    };
    super::blocking(move || crate::navidrome::album_list(&server, &username)).await
}

#[tauri::command]
pub async fn navidrome_album_songs(
    state: State<'_, AppState>,
    server: String,
    username: String,
    id: String,
) -> Result<serde_json::Value, String> {
    let (saved_server, saved_user) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
            db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
        )
    };
    let server = if server.is_empty() {
        saved_server
    } else {
        server
    };
    let username = if username.is_empty() {
        saved_user
    } else {
        username
    };
    let (name, artist, songs) =
        super::blocking(move || crate::navidrome::album_songs(&server, &username, &id)).await?;
    Ok(json!({ "name": name, "artist": artist, "songs": songs }))
}

#[tauri::command]
pub async fn navidrome_all_songs(
    state: State<'_, AppState>,
    server: String,
    username: String,
    offset: u64,
) -> Result<serde_json::Value, String> {
    let (saved_server, saved_user) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
            db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
        )
    };
    let server = if server.is_empty() {
        saved_server
    } else {
        server
    };
    let username = if username.is_empty() {
        saved_user
    } else {
        username
    };
    // password（keyring）一并带出：封面 URL 也要用它签名；
    // Subsonic 标准 `search3` 响应不含 `total` 字段，首屏顺带尝试 `getScanStatus.count` 获取曲库总数，
    // 并以 `hasMore = songs.len() >= SONG_PAGE_SIZE` 作为可靠分页判据。
    let (server2, username2) = (server.clone(), username.clone());
    let (v, password, scanned_total) = super::blocking(
        move || -> Result<(serde_json::Value, String, Option<u64>), String> {
            let password = crate::navidrome::get_password_pub(&server2, &username2)?;
            let v = crate::navidrome::search_all(&server2, &username2, &password, offset)?;
            let scanned_total = if offset == 0 {
                crate::navidrome::library_song_total(&server2, &username2)
            } else {
                None
            };
            Ok((v, password, scanned_total))
        },
    )
    .await?;
    let empty = Vec::new();
    let songs = v
        .pointer("/subsonic-response/searchResult3/song")
        .and_then(|x| x.as_array())
        .unwrap_or(&empty);
    let list: Vec<crate::navidrome::NdSong> = songs
        .iter()
        .map(|s| crate::navidrome::song_from_pub(s, &server, &username, &password))
        .collect();
    let has_more = list.len() >= crate::navidrome::SONG_PAGE_SIZE;
    let loaded_end = offset.saturating_add(list.len() as u64);
    let raw_total = v
        .pointer("/subsonic-response/searchResult3/total")
        .and_then(|x| x.as_u64())
        .or(scanned_total)
        .unwrap_or(0);
    let total = if !has_more {
        raw_total.max(loaded_end)
    } else {
        raw_total
    };
    Ok(json!({ "songs": list, "total": total, "hasMore": has_more }))
}

#[tauri::command]
pub async fn navidrome_play(
    app: AppHandle,
    request_id: u64,
    server: String,
    username: String,
    track: NdPlayReq,
) -> Result<(), String> {
    super::resolve_play(app, request_id, move |app| {
        navidrome_play_task(app, request_id, server, username, track)
    })
    .await
}

/// 同步任务体：stream_url 内部读凭据管理器（阻塞 IO）
fn navidrome_play_task(
    app: &AppHandle,
    request_id: u64,
    server: String,
    username: String,
    track: NdPlayReq,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let (saved_server, saved_user) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
            db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
        )
    };
    let server = if server.is_empty() {
        saved_server
    } else {
        server
    };
    let username = if username.is_empty() {
        saved_user
    } else {
        username
    };
    let url = crate::navidrome::stream_url(&server, &username, &track.id)?;
    let info = TrackInfo {
        preload_index: None,
        request_id: None,
        id: None,
        kind: "navidrome".into(),
        path: String::new(),
        title: track.title,
        artist: track.artist,
        album: track.album,
        cover: track.cover,
        duration_ms: track.duration_ms,
        nid: None,
        qid: Some(track.id),
        kgid: None,
        quality: None,
    };
    engine_clone(&state).check_request(request_id)?;
    engine_clone(&state).play_url(request_id, url, info, ("").to_owned(), false)
}

#[tauri::command]
pub async fn navidrome_lyric(
    state: State<'_, AppState>,
    id: String,
) -> Result<crate::models::LyricsPayload, String> {
    let server = crate::navidrome::norm_base(&{
        let conn = state.db.lock();
        db::get_setting(&conn, "navidrome_server").unwrap_or_default()
    });
    let username = {
        let conn = state.db.lock();
        db::get_setting(&conn, "navidrome_username").unwrap_or_default()
    };
    super::blocking(move || crate::navidrome::lyrics(&server, &username, &id)).await
}
