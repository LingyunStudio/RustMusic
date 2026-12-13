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

/// 统一桌面搜索通道：music.search.SearchCgiService / DoSearchForQQMusicDesktop。
/// 支持全部 5 种类型（0=单曲 1=歌手 2=专辑 3=歌单 7=歌词），匿名带 zzc 签名即可用；
/// 偶发 2001 限流或瞬时异常时短暂退避重试一次。
/// 注：旧 soso 接口（search_for_qq_cp / client_search_cp）及 adsense 接口已失效
/// （前者挂起 5s 后返回 HTTP 500，后者返回 500003），不再调用。
fn desktop_search(
    keyword: &str,
    st_code: i64,
    limit: i64,
    page: i64,
) -> Result<serde_json::Value, String> {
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
    let mut last_err = String::new();
    for attempt in 0..2 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        match musicu_signed(&payload, None) {
            Ok(resp) => {
                let code = resp
                    .pointer("/req_1/code")
                    .and_then(|c| c.as_i64())
                    .unwrap_or(-1);
                if code == 0 {
                    return Ok(resp);
                }
                last_err = crate::i18n::pick(
                    format!("搜索接口返回异常（code {code}）"),
                    format!("Search API error (code {code})"),
                );
            }
            Err(e) => {
                last_err = e;
            }
        }
    }
    // 歌单类型（search_type=3）明文 musicu.fcg 亦可用；其余类型明文固定 2001，跳过以省耗时
    if st_code == 3 {
        if let Ok(resp) = super::browse::musicu_plain(&payload) {
            if resp.pointer("/req_1/code").and_then(|c| c.as_i64()) == Some(0) {
                return Ok(resp);
            }
        }
    }
    Err(crate::i18n::pick(
        format!("QQ 音乐搜索失败: {last_err}"),
        format!("QQ Music search failed: {last_err}"),
    ))
}

fn fetch_smartbox(keyword: &str) -> Option<serde_json::Value> {
    let url = format!(
        "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key={}&format=json&g_tk=5381",
        form_encode(keyword)
    );
    let text = plain_get(&url, "https://y.qq.com/").ok()?;
    serde_json::from_str::<serde_json::Value>(&text).ok()
}

/// QQ 音乐搜索联想建议（smartbox_new.fcg，3.5s 短超时无重试）
pub fn search_suggest(keyword: &str) -> Result<crate::models::OnlineSearchSuggest, String> {
    use crate::models::{OnlineSearchSuggest, OnlineSuggestItem};
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(OnlineSearchSuggest {
            source: "qq".into(),
            keyword: String::new(),
            items: vec![],
        });
    }
    let url = format!(
        "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key={}&format=json&g_tk=5381",
        form_encode(kw)
    );
    let resp = http_agent()
        .get(&url)
        .set("Referer", "https://y.qq.com/")
        .set("User-Agent", UA)
        .timeout(Duration::from_millis(3500))
        .call()
        .map_err(|e| crate::net::sanitize_err(&e))?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;

    let mut items: Vec<OnlineSuggestItem> = Vec::new();
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let mut push_item = |kind: &str, text: String, subtitle: String, id: String, cover: String| {
        let t = text.trim().to_string();
        if t.is_empty() {
            return;
        }
        if seen.insert((kind.to_string(), t.to_lowercase())) {
            items.push(OnlineSuggestItem {
                kind: kind.to_string(),
                text: t,
                subtitle: subtitle.trim().to_string(),
                id,
                cover: qq_https(&cover),
            });
        }
    };

    if let Some(list) = v.pointer("/data/song/itemlist").and_then(|x| x.as_array()) {
        for s in list.iter().take(5) {
            let name = s.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let singer = s.get("singer").and_then(|x| x.as_str()).unwrap_or("");
            let mid = s.get("mid").and_then(|x| x.as_str()).unwrap_or("");
            push_item(
                "song",
                name.to_string(),
                singer.to_string(),
                mid.to_string(),
                String::new(),
            );
        }
    }
    if let Some(list) = v.pointer("/data/singer/itemlist").and_then(|x| x.as_array()) {
        for a in list.iter().take(3) {
            let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let mid = a.get("mid").and_then(|x| x.as_str()).unwrap_or("");
            let pic = a.get("pic").and_then(|x| x.as_str()).unwrap_or("");
            push_item(
                "artist",
                name.to_string(),
                String::new(),
                mid.to_string(),
                pic.to_string(),
            );
        }
    }
    if let Some(list) = v.pointer("/data/album/itemlist").and_then(|x| x.as_array()) {
        for al in list.iter().take(3) {
            let name = al.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let singer = al.get("singer").and_then(|x| x.as_str()).unwrap_or("");
            let mid = al.get("mid").and_then(|x| x.as_str()).unwrap_or("");
            let pic = al.get("pic").and_then(|x| x.as_str()).unwrap_or("");
            push_item(
                "album",
                name.to_string(),
                singer.to_string(),
                mid.to_string(),
                pic.to_string(),
            );
        }
    }

    Ok(OnlineSearchSuggest {
        source: "qq".into(),
        keyword: kw.to_string(),
        items,
    })
}

fn smartbox_songs(keyword: &str) -> Vec<QqSong> {
    let Some(v) = fetch_smartbox(keyword) else {
        return vec![];
    };
    let Some(list) = v.pointer("/data/song/itemlist").and_then(|x| x.as_array()) else {
        return vec![];
    };
    list.iter()
        .filter_map(|s| {
            let mid = s.get("mid").and_then(|x| x.as_str())?.trim();
            let name = s.get("name").and_then(|x| x.as_str())?.trim();
            if mid.is_empty() || name.is_empty() {
                return None;
            }
            let song_id = s
                .get("id")
                .and_then(|x| {
                    x.as_u64()
                        .or_else(|| x.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(0);
            Some(QqSong {
                id: mid.to_string(),
                song_id,
                name: name.to_string(),
                singer: s
                    .get("singer")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                album: String::new(),
                album_mid: String::new(),
                media_mid: String::new(),
                duration_ms: 0,
                vip: false,
            })
        })
        .collect()
}

pub fn search(keyword: &str, limit: i64, page: i64) -> Result<Vec<QqSong>, String> {
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok(vec![]);
    }
    match desktop_search(keyword, 0, limit, page) {
        Ok(resp) => {
            let out = resp
                .pointer("/req_1/data/body/song/list")
                .and_then(|v| v.as_array())
                .map(|list| list.iter().filter_map(song_from_search_json).collect())
                .unwrap_or_default();
            Ok(out)
        }
        Err(err) => {
            if page == 1 {
                let fallback = smartbox_songs(keyword);
                if !fallback.is_empty() {
                    return Ok(fallback);
                }
            }
            Err(err)
        }
    }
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

    let st_code = match kind {
        "artist" => 1,
        "album" => 2,
        "playlist" => 3,
        "lyric" => 7,
        _ => 0,
    };

    // 主通道：DoSearchForQQMusicDesktop（全类型统一，偶发 2001 自动短暂重试一次）
    let desktop_res = desktop_search(keyword, st_code, limit, page);

    if let Ok(resp) = desktop_res {
        let total = resp
            .pointer("/req_1/data/meta/sum")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let next_page = resp
            .pointer("/req_1/data/meta/nextpage")
            .and_then(|v| v.as_i64())
            .unwrap_or(-1);

        match kind {
            "song" => {
                let songs: Vec<QqSong> = resp
                    .pointer("/req_1/data/body/song/list")
                    .and_then(|v| v.as_array())
                    .map(|list| list.iter().filter_map(song_from_search_json).collect())
                    .unwrap_or_default();
                let got = songs.len() as i64;
                out.total = total.max(got);
                out.has_more = got > 0 && (next_page > 0 || page * limit < total);
                out.songs = songs;
            }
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

    let desktop_err = desktop_res.unwrap_err();
    // 备用通道：仅使用仍在线的快速接口（smartbox / client_music_search_songlist），
    // 不再调用已永久 500 且挂起 5s 的 search_for_qq_cp。
    search_typed_fallback(keyword, kind, limit, page, out, desktop_err)
}

fn search_typed_fallback(
    keyword: &str,
    kind: &str,
    limit: i64,
    page: i64,
    mut out: QqTypedSearchResult,
    desktop_err: String,
) -> Result<QqTypedSearchResult, String> {
    match kind {
        "song" if page == 1 => {
            let songs = smartbox_songs(keyword);
            if songs.is_empty() {
                return Err(desktop_err);
            }
            out.total = songs.len() as i64;
            out.has_more = false;
            out.songs = songs;
            Ok(out)
        }
        "artist" if page == 1 => {
            let mut seen = std::collections::HashSet::<String>::new();
            let mut artists = Vec::new();
            if let Some(v) = fetch_smartbox(keyword) {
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
                                format!(
                                    "https://y.gtimg.cn/music/photo_new/T001R300x300M000{mid}.jpg"
                                )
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
            if artists.is_empty() {
                return Err(desktop_err);
            }
            out.total = artists.len() as i64;
            out.has_more = false;
            out.artists = artists;
            Ok(out)
        }
        "album" if page == 1 => {
            let mut albums = Vec::new();
            if let Some(v) = fetch_smartbox(keyword) {
                if let Some(list) = v
                    .pointer("/data/album/itemlist")
                    .and_then(|x| x.as_array())
                {
                    for a in list {
                        let mid = a.get("mid").and_then(|x| x.as_str()).unwrap_or("").trim();
                        let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                        if mid.is_empty() || name.is_empty() {
                            continue;
                        }
                        let cover = a
                            .get("pic")
                            .and_then(|x| x.as_str())
                            .map(qq_https)
                            .filter(|u| !u.is_empty())
                            .unwrap_or_else(|| {
                                format!(
                                    "https://y.gtimg.cn/music/photo_new/T002R300x300M000{mid}.jpg"
                                )
                            });
                        albums.push(crate::models::OnlineAlbumItem {
                            source: "qq".into(),
                            id: mid.to_string(),
                            name: crate::models::clean_lyric_snippet(name),
                            artist: a
                                .get("singer")
                                .and_then(|x| x.as_str())
                                .unwrap_or("")
                                .to_string(),
                            cover,
                            publish_time: String::new(),
                            song_count: 0,
                        });
                    }
                }
            }
            if albums.is_empty() {
                return Err(desktop_err);
            }
            out.total = albums.len() as i64;
            out.has_more = false;
            out.albums = albums;
            Ok(out)
        }
        "playlist" => {
            let kw_enc = form_encode(keyword);
            let page_no = (page - 1).max(0);
            let url = format!(
                "https://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist?remoteplace=txt.yqq.playlist&query={kw_enc}&page_no={page_no}&num_per_page={limit}&format=json&g_tk=5381"
            );
            let text = plain_get(&url, "https://y.qq.com/").map_err(|_| desktop_err.clone())?;
            let resp: serde_json::Value =
                serde_json::from_str(&text).map_err(|_| desktop_err.clone())?;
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
        _ => Err(desktop_err),
    }
}
