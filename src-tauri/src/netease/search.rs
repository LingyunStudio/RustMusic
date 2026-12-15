//! 网易云搜索、联想建议、分类搜索与歌手/专辑曲目详情。

use super::crypto::{weapi_post, weapi_post_fast};
use super::models::*;

/// 网易云搜索联想建议（优先 /weapi/search/suggest/web 富建议 + /weapi/search/suggest/keyword 兜底）
pub fn search_suggest(
    keyword: &str,
    music_u: Option<&str>,
) -> Result<crate::models::OnlineSearchSuggest, String> {
    use crate::models::{OnlineSearchSuggest, OnlineSuggestItem};
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(OnlineSearchSuggest {
            source: "netease".into(),
            keyword: String::new(),
            items: vec![],
        });
    }
    let payload = serde_json::json!({ "s": kw }).to_string();
    let mut items: Vec<OnlineSuggestItem> = Vec::new();
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let push_item = |items: &mut Vec<OnlineSuggestItem>,
                     seen: &mut std::collections::HashSet<(String, String)>,
                     kind: &str,
                     text: String,
                     subtitle: String,
                     id: String,
                     cover: String| {
        let t = text.trim().to_string();
        if t.is_empty() {
            return;
        }
        let key = (kind.to_string(), t.to_lowercase());
        if seen.insert(key) {
            items.push(OnlineSuggestItem {
                kind: kind.to_string(),
                text: t,
                subtitle: subtitle.trim().to_string(),
                id,
                cover: cover.replace("http://", "https://"),
            });
        }
    };

    if let Ok(v) = weapi_post_fast("/weapi/search/suggest/web", &payload, music_u) {
        if let Some(res) = v.get("result") {
            if let Some(songs) = res.get("songs").and_then(|x| x.as_array()) {
                for s in songs.iter().take(4) {
                    let name = s.get("name").and_then(|x| x.as_str()).unwrap_or("");
                    let artists = s
                        .get("artists")
                        .and_then(|x| x.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                                .collect::<Vec<_>>()
                                .join(" / ")
                        })
                        .unwrap_or_default();
                    let id = s
                        .get("id")
                        .and_then(|x| x.as_i64())
                        .map(|n| n.to_string())
                        .unwrap_or_default();
                    let cover = s
                        .pointer("/album/picUrl")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    push_item(&mut items, &mut seen, "song", name.to_string(), artists, id, cover);
                }
            }
            if let Some(artists) = res.get("artists").and_then(|x| x.as_array()) {
                for a in artists.iter().take(3) {
                    let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("");
                    let id = a
                        .get("id")
                        .and_then(|x| x.as_i64())
                        .map(|n| n.to_string())
                        .unwrap_or_default();
                    let cover = a
                        .get("img1v1Url")
                        .or_else(|| a.get("picUrl"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    push_item(&mut items, &mut seen, "artist", name.to_string(), String::new(), id, cover);
                }
            }
            if let Some(albums) = res.get("albums").and_then(|x| x.as_array()) {
                for al in albums.iter().take(3) {
                    let name = al.get("name").and_then(|x| x.as_str()).unwrap_or("");
                    let sub = al
                        .pointer("/artist/name")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    let id = al
                        .get("id")
                        .and_then(|x| x.as_i64())
                        .map(|n| n.to_string())
                        .unwrap_or_default();
                    let cover = al
                        .get("picUrl")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    push_item(&mut items, &mut seen, "album", name.to_string(), sub, id, cover);
                }
            }
            if let Some(pls) = res.get("playlists").and_then(|x| x.as_array()) {
                for pl in pls.iter().take(2) {
                    let name = pl.get("name").and_then(|x| x.as_str()).unwrap_or("");
                    let id = pl
                        .get("id")
                        .and_then(|x| x.as_i64())
                        .map(|n| n.to_string())
                        .unwrap_or_default();
                    let cover = pl
                        .get("coverImgUrl")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    push_item(&mut items, &mut seen, "playlist", name.to_string(), String::new(), id, cover);
                }
            }
        }
    }

    // 补充移动端关键词建议（输入半截词/拼音时更灵敏）
    if items.len() < 8 {
        let kw_payload = serde_json::json!({ "s": kw, "type": "mobile" }).to_string();
        if let Ok(v) = weapi_post_fast("/weapi/search/suggest/keyword", &kw_payload, music_u) {
            if let Some(arr) = v.pointer("/result/allMatch").and_then(|x| x.as_array()) {
                for entry in arr.iter().take(8) {
                    if items.len() >= 12 {
                        break;
                    }
                    if let Some(text) = entry.get("keyword").and_then(|x| x.as_str()) {
                        push_item(
                            &mut items,
                            &mut seen,
                            "keyword",
                            text.to_string(),
                            String::new(),
                            String::new(),
                            String::new(),
                        );
                    }
                }
            }
        }
    }

    Ok(OnlineSearchSuggest {
        source: "netease".into(),
        keyword: kw.to_string(),
        items,
    })
}

// ---------- 业务接口 ----------

/// 搜索歌曲（标准 web 搜索接口，匿名可用，字段兼容新旧两套）
pub fn search(
    keyword: &str,
    limit: i64,
    offset: i64,
    music_u: Option<&str>,
) -> Result<NetSearchResult, String> {
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok(NetSearchResult {
            total: 0,
            songs: vec![],
        });
    }
    let payload = serde_json::json!({
        "s": keyword, "type": 1, "offset": offset,
        "limit": limit, "total": true
    })
    .to_string();

    let resp = weapi_post("/weapi/search/get", &payload, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("NetEase search failed (code {code})")
        } else {
            format!("网易云搜索失败（code {code}）")
        });
    }
    let songs_json = resp
        .pointer("/result/songs")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    let total = resp
        .pointer("/result/songCount")
        .and_then(|c| c.as_i64())
        .unwrap_or(songs_json.len() as i64);
    let mut songs: Vec<NetSong> = songs_json
        .into_iter()
        .filter_map(|s| serde_json::from_value(s).ok())
        .map(|mut s: NetSong| {
            // 归一化：旧版字段（artists/album/duration）并入新版字段（ar/al/dt），
            // 保证前端始终读到一致的字段
            if s.ar.is_empty() {
                s.ar = std::mem::take(&mut s.ar_legacy);
            }
            if s.dt == 0 {
                s.dt = s.dt_legacy;
            }
            if s.al.name.is_empty() {
                s.al.name = s
                    .al_legacy
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            if s.al.pic_url.is_none() {
                s.al.pic_url = s
                    .al_legacy
                    .get("picUrl")
                    .and_then(|v| v.as_str())
                    .map(|x| x.to_string());
            }
            s
        })
        .collect();
    // 搜索接口的专辑对象常常缺少封面，批量补一次歌曲详情
    enrich_covers(&mut songs, music_u);
    Ok(NetSearchResult { total, songs })
}

/// 批量拉取歌曲详情，补齐缺失的专辑封面 picUrl
pub(super) fn enrich_covers(songs: &mut [NetSong], music_u: Option<&str>) {
    let missing: Vec<i64> = songs
        .iter()
        .filter(|s| s.al.pic_url.is_none() && s.al_legacy.get("picUrl").is_none())
        .map(|s| s.id)
        .collect();
    if missing.is_empty() {
        return;
    }
    let ids_json = serde_json::to_string(&missing).unwrap_or_default();
    let c_json = serde_json::to_string(
        &missing
            .iter()
            .map(|id| serde_json::json!({ "id": id }))
            .collect::<Vec<_>>(),
    )
    .unwrap_or_default();
    let payload = serde_json::json!({ "c": c_json, "ids": ids_json, "csrf_token": "" }).to_string();
    if let Ok(resp) = weapi_post("/weapi/v3/song/detail", &payload, music_u) {
        if let Some(details) = resp.get("songs").and_then(|s| s.as_array()) {
            for d in details {
                let id = d.get("id").and_then(|v| v.as_i64());
                let pic = d
                    .pointer("/al/picUrl")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                if let (Some(id), Some(pic)) = (id, pic) {
                    if let Some(s) = songs.iter_mut().find(|s| s.id == id) {
                        if s.al.pic_url.is_none() {
                            s.al.pic_url = Some(pic);
                        }
                    }
                }
            }
        }
    }
}

pub(super) fn normalize_net_song(mut s: NetSong) -> NetSong {
    if s.ar.is_empty() {
        s.ar = std::mem::take(&mut s.ar_legacy);
    }
    if s.dt == 0 {
        s.dt = s.dt_legacy;
    }
    if s.al.name.is_empty() {
        s.al.name = s
            .al_legacy
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    if s.al.pic_url.is_none() {
        s.al.pic_url = s
            .al_legacy
            .get("picUrl")
            .and_then(|v| v.as_str())
            .map(|x| x.to_string());
    }
    s
}

/// 毫秒时间戳 → YYYY-MM-DD（Howard Hinnant 民用日历算法，免引入额外日期依赖）
fn fmt_unix_ms_date(ms: i64) -> String {
    if ms <= 0 {
        return String::new();
    }
    let z = ms / 86_400_000 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

/// 多类型搜索（单曲 / 歌手 / 歌词 / 专辑 / 歌单），仅访问网易云官方接口
pub fn search_typed(
    keyword: &str,
    search_type: &str,
    limit: i64,
    offset: i64,
    music_u: Option<&str>,
) -> Result<NetTypedSearchResult, String> {
    let keyword = keyword.trim();
    let kind = match search_type {
        "artist" | "lyric" | "album" | "playlist" => search_type,
        _ => "song",
    };
    let mut empty = NetTypedSearchResult {
        source: "netease".into(),
        search_type: kind.into(),
        total: 0,
        has_more: false,
        songs: vec![],
        lyrics: vec![],
        artists: vec![],
        albums: vec![],
        playlists: vec![],
    };
    if keyword.is_empty() {
        return Ok(empty);
    }

    if kind == "song" {
        let r = search(keyword, limit, offset, music_u)?;
        let got = r.songs.len() as i64;
        empty.total = r.total;
        empty.has_more = got > 0 && (offset + got) < r.total;
        empty.songs = r.songs;
        return Ok(empty);
    }

    let type_code = match kind {
        "album" => 10,
        "artist" => 100,
        "playlist" => 1000,
        "lyric" => 1006,
        _ => 1,
    };
    let payload = serde_json::json!({
        "s": keyword,
        "type": type_code,
        "offset": offset,
        "limit": limit,
        "total": true,
        "csrf_token": ""
    })
    .to_string();

    // cloudsearch 对歌词/专辑/歌手/歌单字段更完整（含封面与高亮歌词），失败时回退老 search/get
    let resp = match weapi_post("/weapi/cloudsearch/get/web", &payload, music_u) {
        Ok(v) if v.get("code").and_then(|c| c.as_i64()) == Some(200) => v,
        _ => weapi_post("/weapi/search/get", &payload, music_u)?,
    };
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("NetEase search failed (code {code})")
        } else {
            format!("网易云搜索失败（code {code}）")
        });
    }

    match kind {
        "artist" => {
            let list = resp
                .pointer("/result/artists")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let total = resp
                .pointer("/result/artistCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(list.len() as i64);
            let artists: Vec<crate::models::OnlineArtistItem> = list
                .into_iter()
                .filter_map(|a| {
                    let id = a.get("id").and_then(|v| v.as_i64())?;
                    let name = a.get("name").and_then(|v| v.as_str())?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let cover = a
                        .get("picUrl")
                        .or_else(|| a.get("img1v1Url"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let alias = a
                        .get("alias")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str())
                                .filter(|s| !s.trim().is_empty())
                                .take(2)
                                .collect::<Vec<_>>()
                                .join(" / ")
                        })
                        .unwrap_or_default();
                    Some(crate::models::OnlineArtistItem {
                        source: "netease".into(),
                        id: id.to_string(),
                        name,
                        cover,
                        alias,
                        song_count: a.get("musicSize").and_then(|v| v.as_i64()).unwrap_or(0),
                        album_count: a.get("albumSize").and_then(|v| v.as_i64()).unwrap_or(0),
                    })
                })
                .collect();
            let got = artists.len() as i64;
            empty.total = total;
            empty.has_more = got > 0 && (offset + got) < total;
            empty.artists = artists;
        }
        "album" => {
            let list = resp
                .pointer("/result/albums")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let total = resp
                .pointer("/result/albumCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(list.len() as i64);
            let albums: Vec<crate::models::OnlineAlbumItem> = list
                .into_iter()
                .filter_map(|a| {
                    let id = a.get("id").and_then(|v| v.as_i64())?;
                    let name = a.get("name").and_then(|v| v.as_str())?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let artist = a
                        .pointer("/artist/name")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            a.get("artists")
                                .and_then(|v| v.as_array())
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|x| x.get("name").and_then(|n| n.as_str()))
                                        .collect::<Vec<_>>()
                                        .join(" / ")
                                })
                                .unwrap_or_default()
                        });
                    let cover = a
                        .get("picUrl")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let publish_time = fmt_unix_ms_date(
                        a.get("publishTime").and_then(|v| v.as_i64()).unwrap_or(0),
                    );
                    Some(crate::models::OnlineAlbumItem {
                        source: "netease".into(),
                        id: id.to_string(),
                        name,
                        artist,
                        cover,
                        publish_time,
                        song_count: a.get("size").and_then(|v| v.as_i64()).unwrap_or(0),
                    })
                })
                .collect();
            let got = albums.len() as i64;
            empty.total = total;
            empty.has_more = got > 0 && (offset + got) < total;
            empty.albums = albums;
        }
        "playlist" => {
            let list = resp
                .pointer("/result/playlists")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let total = resp
                .pointer("/result/playlistCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(list.len() as i64);
            let playlists: Vec<crate::models::OnlinePlaylistItem> = list
                .into_iter()
                .filter_map(|p| {
                    let id = p.get("id").and_then(|v| v.as_i64())?;
                    let name = p.get("name").and_then(|v| v.as_str())?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    Some(crate::models::OnlinePlaylistItem {
                        source: "netease".into(),
                        id: id.to_string(),
                        name,
                        creator: p
                            .pointer("/creator/nickname")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        cover: p
                            .get("coverImgUrl")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        track_count: p.get("trackCount").and_then(|v| v.as_i64()).unwrap_or(0),
                        play_count: p.get("playCount").and_then(|v| v.as_i64()).unwrap_or(0),
                        description: p
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .chars()
                            .take(120)
                            .collect(),
                    })
                })
                .collect();
            let got = playlists.len() as i64;
            empty.total = total;
            empty.has_more = got > 0 && (offset + got) < total;
            empty.playlists = playlists;
        }
        "lyric" => {
            let list = resp
                .pointer("/result/songs")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let total = resp
                .pointer("/result/songCount")
                .and_then(|v| v.as_i64())
                .unwrap_or(list.len() as i64);
            let mut songs = Vec::with_capacity(list.len());
            let mut snippets = Vec::with_capacity(list.len());
            for raw in list {
                let snippet = if let Some(arr) = raw.get("lyrics").and_then(|v| v.as_array()) {
                    let joined = arr
                        .iter()
                        .filter_map(|x| x.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    crate::models::clean_lyric_snippet(&joined)
                } else if let Some(txt) = raw.pointer("/lyrics/txt").and_then(|v| v.as_str()) {
                    crate::models::clean_lyric_snippet(txt)
                } else {
                    String::new()
                };
                if let Ok(s) = serde_json::from_value::<NetSong>(raw) {
                    songs.push(normalize_net_song(s));
                    snippets.push(snippet);
                }
            }
            enrich_covers(&mut songs, music_u);
            let lyrics: Vec<NetLyricItem> = songs
                .into_iter()
                .zip(snippets)
                .map(|(song, lyric_snippet)| NetLyricItem {
                    song,
                    lyric_snippet,
                })
                .collect();
            let got = lyrics.len() as i64;
            empty.total = total;
            empty.has_more = got > 0 && (offset + got) < total;
            empty.lyrics = lyrics;
        }
        _ => {}
    }

    Ok(empty)
}

/// 歌手热门歌曲（网易云 `/weapi/v1/artist/{id}`，返回前 50 首热门曲目）
pub fn artist_tracks(artist_id: i64, music_u: Option<&str>) -> Result<NetCollectionDetail, String> {
    let path = format!("/weapi/v1/artist/{artist_id}");
    let resp = weapi_post(&path, r#"{"csrf_token":""}"#, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("Failed to fetch NetEase artist tracks (code {code})")
        } else {
            format!("获取网易云歌手歌曲失败（code {code}）")
        });
    }
    let name = resp
        .pointer("/artist/name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let cover = resp
        .pointer("/artist/picUrl")
        .or_else(|| resp.pointer("/artist/img1v1Url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut songs: Vec<NetSong> = resp
        .get("hotSongs")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| serde_json::from_value::<NetSong>(x.clone()).ok())
                .map(normalize_net_song)
                .collect()
        })
        .unwrap_or_default();
    enrich_covers(&mut songs, music_u);
    Ok(NetCollectionDetail {
        id: artist_id,
        name,
        cover,
        subtitle: crate::i18n::pick("网易云歌手热门歌曲", "NetEase Artist Top Tracks").into(),
        songs,
    })
}

/// 专辑歌曲详情（网易云 `/weapi/v1/album/{id}`）
pub fn album_tracks(album_id: i64, music_u: Option<&str>) -> Result<NetCollectionDetail, String> {
    let path = format!("/weapi/v1/album/{album_id}");
    let resp = weapi_post(&path, r#"{"csrf_token":""}"#, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(if crate::i18n::is_en() {
            format!("Failed to fetch NetEase album tracks (code {code})")
        } else {
            format!("获取网易云专辑详情失败（code {code}）")
        });
    }
    let name = resp
        .pointer("/album/name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let cover = resp
        .pointer("/album/picUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let artist = resp
        .pointer("/album/artist/name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut songs: Vec<NetSong> = resp
        .get("songs")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| serde_json::from_value::<NetSong>(x.clone()).ok())
                .map(|mut s| {
                    s = normalize_net_song(s);
                    if s.al.name.is_empty() && !name.is_empty() {
                        s.al.name = name.clone();
                    }
                    if s.al.pic_url.is_none() && !cover.is_empty() {
                        s.al.pic_url = Some(cover.clone());
                    }
                    s
                })
                .collect()
        })
        .unwrap_or_default();
    enrich_covers(&mut songs, music_u);
    Ok(NetCollectionDetail {
        id: album_id,
        name,
        cover,
        subtitle: if artist.is_empty() {
            crate::i18n::pick("网易云专辑", "NetEase Album").into()
        } else {
            artist
        },
        songs,
    })
}

