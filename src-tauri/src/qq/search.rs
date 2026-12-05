//! 搜索（匿名可用）。

use super::*;

// ---------- 搜索（匿名可用） ----------

/// 从搜索条目解析 QqSong（新旧通道字段兼容：
/// 新=mid/name/singer/album.mid、旧=songmid/songname/albummid）
fn song_from_search_json(s: &serde_json::Value) -> Option<QqSong> {
    let id = s
        .get("mid")
        .or_else(|| s.get("songmid"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if id.is_empty() {
        return None;
    }
    let singer = s
        .get("singer")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .unwrap_or_default();
    Some(QqSong {
        id: id.to_string(),
        song_id: s
            .get("songid")
            .or_else(|| s.get("id"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        name: s
            .get("name")
            .or_else(|| s.get("songname"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        singer,
        album: s
            .pointer("/album/name")
            .or_else(|| s.get("albumname"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        album_mid: s
            .pointer("/album/mid")
            .or_else(|| s.get("albummid"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        media_mid: s
            .get("media_mid")
            .or_else(|| s.get("strMediaMid"))
            .or_else(|| s.pointer("/file/mediaMid"))
            .or_else(|| s.pointer("/file/media_mid"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        duration_ms: s
            .get("interval")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            .max(0) as u64
            * 1000,
        vip: s
            .pointer("/pay/pay_play")
            .or_else(|| s.pointer("/pay/payplay"))
            .and_then(|v| v.as_i64())
            .map(|v| v != 0)
            .unwrap_or(false),
    })
}

pub fn search(keyword: &str, limit: i64, page: i64) -> Result<Vec<QqSong>, String> {
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok(vec![]);
    }
    // 主通道：soso 明文接口 search_for_qq_cp（匿名 GET 可用）。
    // 同族 client_search_cp 已 500，签名版 SearchCgiService 对部分网络
    // 返回 500003（拒绝匿名请求），故以明文 soso 为主。
    let url = format!(
        "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w={}&format=json&n={}&p={}&g_tk=5381",
        form_encode(keyword),
        limit,
        page
    );
    let mut last_err: String = match plain_get(&url, "https://y.qq.com/") {
        Err(e) => e,
        Ok(text) => match serde_json::from_str::<serde_json::Value>(&text) {
            Err(e) => crate::i18n::pick(
                format!("soso 通道解析失败: {e}"),
                format!("soso channel parse failed: {e}"),
            ),
            Ok(resp) => {
                if resp.get("code").and_then(|c| c.as_i64()) == Some(0) {
                    if let Some(list) = resp.pointer("/data/song/list").and_then(|v| v.as_array()) {
                        let out: Vec<QqSong> = list.iter().filter_map(song_from_search_json).collect();
                        // code == 0 且返回了合法数组（含 0 条/已过末页）直接返回，不误报搜索失败
                        return Ok(out);
                    }
                }
                let c = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
                crate::i18n::pick(
                    format!("soso 通道无数据（code {c}）"),
                    format!("soso channel returned no data (code {c})"),
                )
            }
        },
    };

    // 备用通道：musicu 的 SearchCgiService（网页版现行搜索，部分网络可用）
    let payload = serde_json::json!({
        "comm": {"ct": 19, "cv": 1859},
        "req_1": {
            "module": "music.adsense.SearchCgiService",
            "method": "DoSearchForQmicMusic",
            "param": {
                "search_type": 0,
                "query": keyword,
                "page_num": page,
                "num_per_page": limit
            }
        }
    });
    if let Ok(resp) = musicu_signed(&payload, None) {
        let code = resp
            .pointer("/req_1/code")
            .and_then(|c| c.as_i64())
            .unwrap_or(-1);
        if code == 0 {
            if let Some(list) = resp
                .pointer("/req_1/data/body/song/list")
                .and_then(|v| v.as_array())
            {
                let out: Vec<QqSong> = list.iter().filter_map(song_from_search_json).collect();
                if !out.is_empty() {
                    return Ok(out);
                }
            }
            last_err = crate::i18n::pick(
                format!("{last_err}，签名通道无歌曲数据"),
                format!("{last_err}, signed channel returned no songs"),
            );
        } else {
            last_err = crate::i18n::pick(
                format!("{last_err}，签名通道 code {code}"),
                format!("{last_err}, signed channel code {code}"),
            );
        }
    } else {
        last_err = crate::i18n::pick(
            format!("{last_err}，签名通道请求失败"),
            format!("{last_err}, signed channel request failed"),
        );
    }
    Err(crate::i18n::pick(
        format!("QQ 音乐搜索失败: {last_err}"),
        format!("QQ Music search failed: {last_err}"),
    ))
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqLyricItem {
    pub song: QqSong,
    pub lyric_snippet: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqTypedSearchResult {
    pub source: String,
    pub search_type: String,
    pub total: i64,
    pub has_more: bool,
    pub songs: Vec<QqSong>,
    pub lyrics: Vec<QqLyricItem>,
    pub artists: Vec<crate::models::OnlineArtistItem>,
    pub albums: Vec<crate::models::OnlineAlbumItem>,
    pub playlists: Vec<crate::models::OnlinePlaylistItem>,
}

fn qq_https(url: &str) -> String {
    let trimmed = url.trim();
    if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    }
}

/// QQ 音乐多类型搜索（单曲 / 歌手 / 歌词 / 专辑 / 歌单），仅访问 QQ 音乐接口
pub fn search_typed(
    keyword: &str,
    search_type: &str,
    limit: i64,
    page: i64,
) -> Result<QqTypedSearchResult, String> {
    let keyword = keyword.trim();
    let kind = match search_type {
        "artist" | "lyric" | "album" | "playlist" => search_type,
        _ => "song",
    };
    let mut out = QqTypedSearchResult {
        source: "qq".into(),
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
        return Ok(out);
    }

    if kind == "song" {
        let songs = search(keyword, limit, page)?;
        let got = songs.len() as i64;
        out.total = got;
        out.has_more = got >= limit;
        out.songs = songs;
        return Ok(out);
    }

    let st_code = match kind {
        "artist" => 1,
        "album" => 2,
        "playlist" => 3,
        "lyric" => 7,
        _ => 0,
    };

    // 主通道：DoSearchForQQMusicDesktop（先签名后明文；部分时段或高频可能返回 2001，失败自动回退 soso/smartbox 通道）
    let payload = serde_json::json!({
        "comm": {"ct": 19, "cv": 1859, "uin": "0"},
        "req_1": {
            "module": "music.search.SearchCgiService",
            "method": "DoSearchForQQMusicDesktop",
            "param": {
                "search_type": st_code,
                "query": keyword,
                "page_num": page,
                "num_per_page": limit
            }
        }
    });
    let desktop_ok = musicu_signed(&payload, None)
        .ok()
        .filter(|r| r.pointer("/req_1/code").and_then(|c| c.as_i64()) == Some(0))
        .or_else(|| {
            super::browse::musicu_plain(&payload)
                .ok()
                .filter(|r| r.pointer("/req_1/code").and_then(|c| c.as_i64()) == Some(0))
        });

    if let Some(resp) = desktop_ok {
        let total = resp
            .pointer("/req_1/data/meta/sum")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let next_page = resp
            .pointer("/req_1/data/meta/nextpage")
            .and_then(|v| v.as_i64())
            .unwrap_or(-1);

        match kind {
            "artist" => {
                let list = resp
                    .pointer("/req_1/data/body/singer/list")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let artists: Vec<crate::models::OnlineArtistItem> = list
                    .into_iter()
                    .filter_map(|s| {
                        let mid = s.get("singerMID").and_then(|v| v.as_str())?.trim();
                        let name = s.get("singerName").and_then(|v| v.as_str())?.trim();
                        if mid.is_empty() || name.is_empty() {
                            return None;
                        }
                        let pic = s
                            .get("singerPic")
                            .and_then(|v| v.as_str())
                            .map(qq_https)
                            .filter(|u| !u.is_empty())
                            .unwrap_or_else(|| {
                                format!(
                                    "https://y.gtimg.cn/music/photo_new/T001R300x300M000{mid}.jpg"
                                )
                            });
                        Some(crate::models::OnlineArtistItem {
                            source: "qq".into(),
                            id: mid.to_string(),
                            name: name.to_string(),
                            cover: pic,
                            alias: String::new(),
                            song_count: s.get("songNum").and_then(|v| v.as_i64()).unwrap_or(0),
                            album_count: s.get("albumNum").and_then(|v| v.as_i64()).unwrap_or(0),
                        })
                    })
                    .collect();
                let got = artists.len() as i64;
                out.total = total.max(got);
                out.has_more = got > 0 && (next_page > 0 || page * limit < total);
                out.artists = artists;
            }
            "album" => {
                let list = resp
                    .pointer("/req_1/data/body/album/list")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let albums: Vec<crate::models::OnlineAlbumItem> = list
                    .into_iter()
                    .filter_map(|a| {
                        let mid = a.get("albumMID").and_then(|v| v.as_str())?.trim();
                        let name = a.get("albumName").and_then(|v| v.as_str())?.trim();
                        if mid.is_empty() || name.is_empty() {
                            return None;
                        }
                        let cover = a
                            .get("albumPic")
                            .and_then(|v| v.as_str())
                            .map(qq_https)
                            .filter(|u| !u.is_empty())
                            .unwrap_or_else(|| {
                                format!(
                                    "https://y.gtimg.cn/music/photo_new/T002R300x300M000{mid}.jpg"
                                )
                            });
                        Some(crate::models::OnlineAlbumItem {
                            source: "qq".into(),
                            id: mid.to_string(),
                            name: name.to_string(),
                            artist: a
                                .get("singerName")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            cover,
                            publish_time: a
                                .get("publicTime")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            song_count: a.get("song_count").and_then(|v| v.as_i64()).unwrap_or(0),
                        })
                    })
                    .collect();
                let got = albums.len() as i64;
                out.total = total.max(got);
                out.has_more = got > 0 && (next_page > 0 || page * limit < total);
                out.albums = albums;
            }
            "playlist" => {
                let list = resp
                    .pointer("/req_1/data/body/songlist/list")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let playlists: Vec<crate::models::OnlinePlaylistItem> = list
                    .into_iter()
                    .filter_map(|p| {
                        let id = match p.get("dissid") {
                            Some(serde_json::Value::String(s)) => s.trim().to_string(),
                            Some(serde_json::Value::Number(n)) => n.to_string(),
                            _ => String::new(),
                        };
                        let name = p.get("dissname").and_then(|v| v.as_str())?.trim();
                        if id.is_empty() || name.is_empty() {
                            return None;
                        }
                        let raw_desc = p
                            .get("introduction")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        Some(crate::models::OnlinePlaylistItem {
                            source: "qq".into(),
                            id,
                            name: crate::models::clean_lyric_snippet(name),
                            creator: p
                                .pointer("/creator/name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            cover: p
                                .get("imgurl")
                                .and_then(|v| v.as_str())
                                .map(qq_https)
                                .unwrap_or_default(),
                            track_count: p.get("song_count").and_then(|v| v.as_i64()).unwrap_or(0),
                            play_count: p.get("listennum").and_then(|v| v.as_i64()).unwrap_or(0),
                            description: crate::models::clean_lyric_snippet(raw_desc)
                                .chars()
                                .take(120)
                                .collect(),
                        })
                    })
                    .collect();
                let got = playlists.len() as i64;
                out.total = total.max(got);
                out.has_more = got > 0 && (next_page > 0 || page * limit < total);
                out.playlists = playlists;
            }
            "lyric" => {
                let list = resp
                    .pointer("/req_1/data/body/song/list")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let lyrics: Vec<QqLyricItem> = list
                    .iter()
                    .filter_map(|item| {
                        let song = song_from_search_json(item)?;
                        let raw = item
                            .get("lyric")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| item.get("content").and_then(|v| v.as_str()))
                            .unwrap_or("");
                        Some(QqLyricItem {
                            song,
                            lyric_snippet: crate::models::clean_lyric_snippet(raw),
                        })
                    })
                    .collect();
                let got = lyrics.len() as i64;
                out.total = total.max(got);
                out.has_more = got > 0 && (next_page > 0 || page * limit < total);
                out.lyrics = lyrics;
            }
            _ => {}
        }
        return Ok(out);
    }

    // 备用通道：soso / smartbox 明文接口（抗 2001 限流，匿名全类型可用）
    search_typed_soso_fallback(keyword, kind, limit, page, out)
}

/// 批量用 CgiGetTrackInfo 将数字 songid 补齐为真实 songmid / album_mid / media_mid
fn backfill_qq_song_mids(items: &mut Vec<QqLyricItem>) {
    let ids: Vec<u64> = items
        .iter()
        .filter(|it| (it.song.id.is_empty() || it.song.id == "0") && it.song.song_id > 0)
        .map(|it| it.song.song_id)
        .collect();
    if ids.is_empty() {
        return;
    }
    let types = vec![0i64; ids.len()];
    let payload = serde_json::json!({
        "comm": {"ct": 24, "cv": 0},
        "req_1": {
            "module": "music.trackInfo.UniformRuleCtrl",
            "method": "CgiGetTrackInfo",
            "param": {"ids": ids, "types": types}
        }
    });
    if let Ok(resp) = super::browse::musicu_plain(&payload) {
        if let Some(tracks) = resp
            .pointer("/req_1/data/tracks")
            .and_then(|v| v.as_array())
        {
            for trk in tracks {
                let sid = trk.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                let mid = trk.get("mid").and_then(|v| v.as_str()).unwrap_or("");
                if sid == 0 || mid.is_empty() {
                    continue;
                }
                let album_mid = trk
                    .pointer("/album/mid")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let media_mid = trk
                    .pointer("/file/media_mid")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                for it in items.iter_mut() {
                    if it.song.song_id == sid {
                        it.song.id = mid.to_string();
                        if !album_mid.is_empty() {
                            it.song.album_mid = album_mid.to_string();
                        }
                        if !media_mid.is_empty() {
                            it.song.media_mid = media_mid.to_string();
                        }
                    }
                }
            }
        }
    }
    items.retain(|it| !it.song.id.is_empty() && it.song.id != "0");
}

fn search_typed_soso_fallback(
    keyword: &str,
    kind: &str,
    limit: i64,
    page: i64,
    mut out: QqTypedSearchResult,
) -> Result<QqTypedSearchResult, String> {
    let kw_enc = form_encode(keyword);
    match kind {
        "artist" => {
            let mut seen = std::collections::HashSet::<String>::new();
            let mut artists = Vec::new();
            // 1. smartbox 精准匹配歌手（含头像）
            if page == 1 {
                let sb_url = format!(
                    "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key={kw_enc}&format=json&g_tk=5381"
                );
                if let Ok(text) = plain_get(&sb_url, "https://y.qq.com/") {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                        if let Some(list) = v
                            .pointer("/data/singer/itemlist")
                            .and_then(|x| x.as_array())
                        {
                            for s in list {
                                let mid = s.get("mid").and_then(|x| x.as_str()).unwrap_or("").trim();
                                let name = s.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                                if mid.is_empty() || name.is_empty() || !seen.insert(mid.to_string()) {
                                    continue;
                                }
                                let cover = s
                                    .get("pic")
                                    .and_then(|x| x.as_str())
                                    .map(qq_https)
                                    .filter(|u| !u.is_empty())
                                    .unwrap_or_else(|| {
                                        format!("https://y.gtimg.cn/music/photo_new/T001R300x300M000{mid}.jpg")
                                    });
                                artists.push(crate::models::OnlineArtistItem {
                                    source: "qq".into(),
                                    id: mid.to_string(),
                                    name: name.to_string(),
                                    cover,
                                    alias: String::new(),
                                    song_count: 0,
                                    album_count: 0,
                                });
                            }
                        }
                    }
                }
            }
            // 2. 补充从 soso 歌曲结果中提取的关联歌手
            let song_url = format!(
                "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w={kw_enc}&format=json&n={limit}&p={page}&t=0&g_tk=5381"
            );
            if let Ok(text) = plain_get(&song_url, "https://y.qq.com/") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                    if let Some(list) = v.pointer("/data/song/list").and_then(|x| x.as_array()) {
                        for item in list {
                            let Some(singers) = item.get("singer").and_then(|x| x.as_array()) else {
                                continue;
                            };
                            for s in singers {
                                let mid = s.get("mid").and_then(|x| x.as_str()).unwrap_or("").trim();
                                let name = s.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                                if mid.is_empty() || name.is_empty() || !seen.insert(mid.to_string()) {
                                    continue;
                                }
                                artists.push(crate::models::OnlineArtistItem {
                                    source: "qq".into(),
                                    id: mid.to_string(),
                                    name: name.to_string(),
                                    cover: format!(
                                        "https://y.gtimg.cn/music/photo_new/T001R300x300M000{mid}.jpg"
                                    ),
                                    alias: String::new(),
                                    song_count: 0,
                                    album_count: 0,
                                });
                            }
                        }
                    }
                }
            }
            out.total = artists.len() as i64;
            out.has_more = false;
            out.artists = artists;
            Ok(out)
        }
        "album" => {
            let url = format!(
                "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w={kw_enc}&format=json&n={limit}&p={page}&t=8&g_tk=5381"
            );
            let text = plain_get(&url, "https://y.qq.com/")?;
            let resp: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| format!("QQ album parse failed: {e}"))?;
            let total = resp
                .pointer("/data/album/totalnum")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let list = resp
                .pointer("/data/album/list")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let albums: Vec<crate::models::OnlineAlbumItem> = list
                .into_iter()
                .filter_map(|a| {
                    let mid = a.get("albumMID").and_then(|v| v.as_str())?.trim();
                    let name = a.get("albumName").and_then(|v| v.as_str())?.trim();
                    if mid.is_empty() || name.is_empty() {
                        return None;
                    }
                    Some(crate::models::OnlineAlbumItem {
                        source: "qq".into(),
                        id: mid.to_string(),
                        name: crate::models::clean_lyric_snippet(name),
                        artist: a
                            .get("singerName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        cover: format!(
                            "https://y.gtimg.cn/music/photo_new/T002R300x300M000{mid}.jpg"
                        ),
                        publish_time: a
                            .get("publicTime")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        song_count: a.get("song_count").and_then(|v| v.as_i64()).unwrap_or(0),
                    })
                })
                .collect();
            let got = albums.len() as i64;
            out.total = total.max(got);
            out.has_more = got > 0 && page * limit < total;
            out.albums = albums;
            Ok(out)
        }
        "playlist" => {
            let page_no = (page - 1).max(0);
            let url = format!(
                "https://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist?remoteplace=txt.yqq.playlist&query={kw_enc}&page_no={page_no}&num_per_page={limit}&format=json&g_tk=5381"
            );
            let text = plain_get(&url, "https://y.qq.com/")?;
            let resp: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| format!("QQ playlist parse failed: {e}"))?;
            let total = resp.pointer("/data/sum").and_then(|v| v.as_i64()).unwrap_or(0);
            let list = resp
                .pointer("/data/list")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let playlists: Vec<crate::models::OnlinePlaylistItem> = list
                .into_iter()
                .filter_map(|p| {
                    let id = match p.get("dissid") {
                        Some(serde_json::Value::String(s)) => s.trim().to_string(),
                        Some(serde_json::Value::Number(n)) => n.to_string(),
                        _ => String::new(),
                    };
                    let name = p.get("dissname").and_then(|v| v.as_str())?.trim();
                    if id.is_empty() || name.is_empty() {
                        return None;
                    }
                    let raw_desc = p.get("introduction").and_then(|v| v.as_str()).unwrap_or("");
                    Some(crate::models::OnlinePlaylistItem {
                        source: "qq".into(),
                        id,
                        name: crate::models::clean_lyric_snippet(name),
                        creator: p
                            .pointer("/creator/name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        cover: p
                            .get("imgurl")
                            .and_then(|v| v.as_str())
                            .map(qq_https)
                            .unwrap_or_default(),
                        track_count: p.get("song_count").and_then(|v| v.as_i64()).unwrap_or(0),
                        play_count: p.get("listennum").and_then(|v| v.as_i64()).unwrap_or(0),
                        description: crate::models::clean_lyric_snippet(raw_desc)
                            .chars()
                            .take(120)
                            .collect(),
                    })
                })
                .collect();
            let got = playlists.len() as i64;
            out.total = total.max(got);
            out.has_more = got > 0 && page * limit < total;
            out.playlists = playlists;
            Ok(out)
        }
        "lyric" => {
            let url = format!(
                "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w={kw_enc}&format=json&n={limit}&p={page}&t=7&g_tk=5381"
            );
            let text = plain_get(&url, "https://y.qq.com/")?;
            let resp: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| format!("QQ lyric parse failed: {e}"))?;
            let total = resp
                .pointer("/data/lyric/totalnum")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let list = resp
                .pointer("/data/lyric/list")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut lyrics: Vec<QqLyricItem> = list
                .iter()
                .filter_map(|item| {
                    let song = song_from_search_json(item)?;
                    let raw = item
                        .get("lyric")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| item.get("content").and_then(|v| v.as_str()))
                        .unwrap_or("");
                    Some(QqLyricItem {
                        song,
                        lyric_snippet: crate::models::clean_lyric_snippet(raw),
                    })
                })
                .collect();
            backfill_qq_song_mids(&mut lyrics);
            let got = lyrics.len() as i64;
            out.total = total.max(got);
            out.has_more = got > 0 && page * limit < total;
            out.lyrics = lyrics;
            Ok(out)
        }
        _ => Ok(out),
    }
}
