//! 网易云账号 UID 解析、用户歌单、歌单曲目分页与“我喜欢”读写。

use std::time::Duration;

use super::crypto::{cookie_header, weapi_post, TIMEOUT, UA};
use super::models::NetSong;

/// 从 music_u 反查账号 ID（老版本登录时未存 uid 的兜底）
pub fn resolve_uid(music_u: &str) -> Result<i64, String> {
    let url = "https://music.163.com/api/nuser/account/get?csrf_token=";
    let resp = crate::net::with_retry(|| {
        crate::net::shared_agent()
            .get(url)
            .set("Cookie", &cookie_header(Some(music_u)))
            .set("User-Agent", UA)
            .set("Referer", "https://music.163.com/")
            .timeout(TIMEOUT)
            .call()
    })
    .map_err(|e| format!("{}: {e}", crate::i18n::pick("账号信息请求失败", "Account info request failed")))?;
    let text = resp
        .into_string()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("账号信息读取失败", "Failed to read account info")))?;
    let v: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("账号信息解析失败", "Failed to parse account info")))?;
    let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("Failed to fetch account info (code {code})")
        } else {
            format!("账号信息获取失败（code {code}）")
        });
    }
    v.pointer("/account/id")
        .and_then(|x| x.as_i64())
        .ok_or_else(|| crate::i18n::pick("响应中缺少账号 ID", "Response missing account ID").into())
}

/// 获取登录账号的歌单列表（分页拉全：只取一页的话，超过 60 个歌单的
/// 账号看不到后面的；“我喜欢的音乐”排在第一个，永远在列表里）
pub fn user_playlists(
    uid: i64,
    music_u: &str,
) -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    const PAGE: i64 = 60;
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    const MAX_PAGES: usize = 50;
    let mut offset = 0i64;
    for _ in 0..MAX_PAGES {
        let payload = serde_json::json!({
            "uid": uid.to_string(),
            "offset": offset.to_string(),
            "limit": PAGE.to_string(),
        })
        .to_string();
        let resp = weapi_post("/weapi/user/playlist", &payload, Some(music_u))?;
        let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
        if code != 200 {
            return Err(if crate::i18n::is_en() {
                format!("Failed to fetch playlists (code {code})")
            } else {
                format!("获取歌单列表失败（code {code}）")
            });
        }
        let more = resp.get("more").and_then(|v| v.as_bool()).unwrap_or(true);
        let list = resp
            .pointer("/playlist")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let got = list.len() as i64;
        let before = out.len();
        for p in list {
            let id = p.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let name = p
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let count = p.get("trackCount").and_then(|v| v.as_i64()).unwrap_or(0);
            if id != 0 && !name.is_empty() && seen.insert(id) {
                out.push(crate::models::UserPlaylistMeta {
                    id,
                    name,
                    track_count: count,
                });
            }
        }
        // 无新增条目或服务端明确 more=false 时终止，避免服务端忽略 offset 导致死循环
        if !more || got < PAGE || out.len() == before || out.len() >= 2000 {
            break;
        }
        offset += PAGE;
    }
    Ok(out)
}

/// 歌单/榜单全量歌曲的短 TTL 缓存：榜单分页每翻一页都全量重拉整个歌单
///（v6 大包 + 每批 200 的详情补全，翻 3 页 = 3 次全量下载）。
/// 榜单内容分钟级稳定，5 分钟缓存把翻页成本降为内存切片。
/// 登录态不同不能混用缓存（可见范围/权益不同），键里带 music_u 比对。
pub fn playlist_tracks_cached(pid: i64, music_u: &str) -> Result<Vec<NetSong>, String> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<
            std::collections::HashMap<i64, (std::time::Instant, String, Vec<NetSong>)>,
        >,
    > = std::sync::OnceLock::new();
    const TTL: Duration = Duration::from_secs(5 * 60);
    const CAP: usize = 16;
    let slot = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(guard) = slot.lock() {
        if let Some((at, key_u, songs)) = guard.get(&pid) {
            if at.elapsed() < TTL && *key_u == music_u {
                return Ok(songs.clone());
            }
        }
    }
    let songs = playlist_tracks(pid, music_u)?;
    if let Ok(mut guard) = slot.lock() {
        while guard.len() >= CAP {
            if let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, (at, _, _))| *at)
                .map(|(k, _)| *k)
            {
                guard.remove(&oldest);
            } else {
                break;
            }
        }
        guard.insert(
            pid,
            (
                std::time::Instant::now(),
                music_u.to_string(),
                songs.clone(),
            ),
        );
    }
    Ok(songs)
}

/// 获取歌单内的全部歌曲（明文 API v6，字段与搜索一致）。
/// v6 详情的 tracks 数组最多只给 1000 条，超出部分（常见于“我喜欢的音乐”
/// 这类大歌单）按 trackIds 用 v3 song/detail 分批补全，最终严格按
/// trackIds 顺序输出。
pub fn playlist_tracks(pid: i64, music_u: &str) -> Result<Vec<NetSong>, String> {
    let url = format!("https://music.163.com/api/v6/playlist/detail?id={pid}&n=1000&csrf_token=");
    let resp = crate::net::with_retry(|| {
        crate::net::shared_agent()
            .get(&url)
            .set("Cookie", &cookie_header(Some(music_u)))
            .set("User-Agent", UA)
            .set("Referer", "https://music.163.com/")
            .timeout(TIMEOUT)
            .call()
    })
    .map_err(|e| format!("{}: {e}", crate::i18n::pick("获取歌单详情失败", "Failed to fetch playlist details")))?;
    let text = resp
        .into_string()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("歌单详情读取失败", "Failed to read playlist details")))?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "{}: {e} | body: {}",
            crate::i18n::pick("歌单详情解析失败", "Failed to parse playlist details"),
            text.chars().take(120).collect::<String>()
        )
    })?;
    let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("Failed to fetch playlist details (code {code})")
        } else {
            format!("获取歌单详情失败（code {code}）")
        });
    }
    let parse_song = |t: &serde_json::Value| -> Option<NetSong> {
        serde_json::from_value::<NetSong>(t.clone()).ok()
    };
    // 详情先归并到 map：v6 的 playlist/tracks（前 1000 条）优先，零请求
    let mut by_id: std::collections::HashMap<i64, NetSong> = std::collections::HashMap::new();
    if let Some(tracks) = v.pointer("/playlist/tracks").and_then(|x| x.as_array()) {
        for t in tracks {
            if let Some(song) = parse_song(t) {
                by_id.insert(song.id, song);
            }
        }
    }
    let ids: Vec<i64> = v
        .pointer("/playlist/trackIds")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|t| t.get("id").and_then(|v| v.as_i64()))
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() {
        // 无 trackIds 的旧响应形状：直接按 tracks 顺序返回
        let mut out = Vec::new();
        if let Some(tracks) = v.pointer("/playlist/tracks").and_then(|x| x.as_array()) {
            for t in tracks {
                if let Some(song) = parse_song(t) {
                    out.push(song);
                }
            }
        }
        return Ok(out);
    }
    // 缺失的详情分批补全（单批 200 个 id，URL/负载都不会过长；
    // 失败只记日志，已有的部分照常导入）
    let missing: Vec<i64> = ids
        .iter()
        .copied()
        .filter(|id| !by_id.contains_key(id))
        .collect();
    for chunk in missing.chunks(200) {
        let c = chunk
            .iter()
            .map(|id| format!(r#"{{"id":{id}}}"#))
            .collect::<Vec<_>>()
            .join(",");
        let ids = chunk
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let payload = serde_json::json!({ "c": format!("[{c}]"), "ids": format!("[{ids}]"), "csrf_token": "" })
            .to_string();
        let resp = match weapi_post("/weapi/v3/song/detail", &payload, Some(music_u)) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[netease] playlist {pid}: song/detail chunk failed: {e}");
                continue;
            }
        };
        if resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0) != 200 {
            continue;
        }
        if let Some(songs) = resp.pointer("/songs").and_then(|x| x.as_array()) {
            for t in songs {
                if let Some(song) = parse_song(t) {
                    by_id.insert(song.id, song);
                }
            }
        }
    }
    // 按 trackIds 顺序输出（直接收集 v6 tracks 会截断；顺序以 trackIds 为准）
    let mut out = Vec::with_capacity(ids.len());
    for id in &ids {
        if let Some(song) = by_id.remove(id) {
            out.push(song);
        }
    }
    if out.len() < ids.len() {
        eprintln!(
            "[netease] playlist {pid}: {} of {} tracks resolved（其余已失效/无详情）",
            out.len(),
            ids.len()
        );
    }
    Ok(out)
}

/// 获取账号“我喜欢”列表的歌曲 ID
pub fn like_list(uid: i64, music_u: &str) -> Result<Vec<i64>, String> {
    let payload = serde_json::json!({ "uid": uid.to_string(), "csrf_token": "" }).to_string();
    let resp = weapi_post("/weapi/song/likelist/get", &payload, Some(music_u))?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("Failed to fetch liked songs (code {code})")
        } else {
            format!("获取喜欢列表失败（code {code}）")
        });
    }
    Ok(resp
        .get("ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default())
}

/// 收藏 / 取消收藏（写入账号的“我喜欢”）
pub fn like(id: i64, like: bool, music_u: &str) -> Result<(), String> {
    let payload = serde_json::json!({
        "trackId": id.to_string(),
        "like": if like { "true" } else { "false" },
        "time": "3", "csrf_token": ""
    })
    .to_string();
    let resp = weapi_post("/weapi/song/like?alg=RT&time=25", &payload, Some(music_u))?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        let msg = resp
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or(crate::i18n::pick("未知错误", "Unknown error"));
        return Err(if crate::i18n::is_en() {
            format!("Favorite failed (code {code}): {msg}")
        } else {
            format!("收藏失败（code {code}）: {msg}")
        });
    }
    Ok(())
}
