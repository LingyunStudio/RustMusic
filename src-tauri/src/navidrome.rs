//! Navidrome（Subsonic 兼容 API）客户端
//!
//! 连接用户自建的 Navidrome / Subsonic 服务器：搜索、专辑浏览、播放流。
//! 认证采用 Subsonic 标准的 salt+token 方案（token = md5(密码 + salt)）；
//! **密码保存在系统凭据管理器**（keyring：Windows 凭据管理器 / Linux Secret Service），不落数据库、不进前端。

use md5::{Digest as Md5Digest, Md5};
use rand::Rng;
use serde::Serialize;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);
const CLIENT: &str = "RustMusic";
const API_VER: &str = "1.16.1";

// ---------- 凭据管理器 ----------

fn keyring_entry(server: &str, username: &str) -> Result<keyring::Entry, String> {
    // 键统一用归一化后的服务器名（补 scheme、去尾斜杠），
    // 避免"存的是 http://…、取的是原始输入"导致键对不上
    let server = norm_base(server);
    let service = if crate::portable::data_dir().is_some() {
        "RustMusic Portable Navidrome"
    } else {
        "RustMusic Navidrome"
    };
    keyring::Entry::new(service, &format!("{server}|{username}")).map_err(|e| {
        crate::i18n::pick(
            format!("凭据管理器不可用: {e}"),
            format!("Credential manager unavailable: {e}"),
        )
    })
}

/// 密码存入 Windows 凭据管理器
pub fn save_password(server: &str, username: &str, password: &str) -> Result<(), String> {
    keyring_entry(server, username)?
        .set_password(password)
        .map_err(|e| {
            crate::i18n::pick(
                format!("凭据保存失败: {e}"),
                format!("Failed to save credentials: {e}"),
            )
        })?;
    pw_cache_invalidate(server, username);
    Ok(())
}

/// 从凭据管理器删除密码
pub fn delete_password(server: &str, username: &str) -> Result<(), String> {
    let r = match keyring_entry(server, username)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(crate::i18n::pick(
            format!("凭据删除失败: {e}"),
            format!("Failed to delete credentials: {e}"),
        )),
    };
    pw_cache_invalidate(server, username);
    r
}

/// 凭据内存缓存：CredRead 是系统调用，此前每个请求读两遍（封面 URL 一遍、
/// get_json 鉴权一遍）、一首歌一遍；密码变更只经 save/delete，改即失效
fn pw_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static C: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    C.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn pw_cache_invalidate(server: &str, username: &str) {
    let key = format!("{}|{username}", norm_base(server));
    if let Ok(mut m) = pw_cache().lock() {
        m.remove(&key);
    }
}

fn get_password(server: &str, username: &str) -> Result<String, String> {
    let key = format!("{}|{username}", norm_base(server));
    if let Ok(m) = pw_cache().lock() {
        if let Some(hit) = m.get(&key) {
            return Ok(hit.clone());
        }
    }
    let pw = keyring_entry(server, username)?
        .get_password()
        .map_err(|_| {
            crate::i18n::pick(
                "未找到保存的密码，请重新保存连接",
                "Saved password not found; please re-save connection",
            )
            .to_string()
        })?;
    if let Ok(mut m) = pw_cache().lock() {
        m.insert(key, pw.clone());
    }
    Ok(pw)
}

// ---------- 基础 ----------

/// 归一化服务器地址：补 scheme、去尾部斜杠（空串返回空串以保留空值校验）
pub fn norm_base(server: &str) -> String {
    let s = server.trim();
    if s.is_empty() {
        return String::new();
    }
    let lower = s.to_ascii_lowercase();
    let s = if lower.starts_with("http://") || lower.starts_with("https://") {
        s.to_string()
    } else {
        format!("http://{s}")
    };
    s.trim_end_matches('/').to_string()
}

fn md5_hex(s: &str) -> String {
    let mut h = Md5::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

const SALT_ALPHABET: &str = "0123456789abcdefghijklmnopqrstuvwxyz";

fn rand_salt() -> String {
    let mut rng = rand::thread_rng();
    (0..12)
        .map(|_| SALT_ALPHABET.as_bytes()[rng.gen_range(0..SALT_ALPHABET.len())] as char)
        .collect()
}

fn enc(s: &str) -> String {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

/// Subsonic 鉴权查询串（token = md5(密码 + salt)，密码来自凭据管理器）
fn auth_query(server: &str, username: &str) -> Result<String, String> {
    let password = get_password(server, username)?;
    let salt = rand_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    Ok(format!(
        "u={}&t={}&s={}&v={API_VER}&c={CLIENT}&f=json",
        enc(username),
        token,
        salt
    ))
}

fn get_json(
    server: &str,
    username: &str,
    endpoint: &str,
    extra: &str,
) -> Result<serde_json::Value, String> {
    let base = norm_base(server);
    let url = format!(
        "{base}/rest/{endpoint}?{}&{extra}",
        auth_query(server, username)?
    );
    let resp = crate::net::call_direct_then_proxy(&url, TIMEOUT, |agent| {
        agent.get(&url).timeout(TIMEOUT).call()
    })
    .map_err(|e| {
        let msg = crate::net::sanitize_err(&e);
        crate::i18n::pick(
            format!("连接 Navidrome 服务器失败: {msg}"),
            format!("Failed to connect to Navidrome server: {msg}"),
        )
    })?;
    let text = resp.into_string().map_err(|e| {
        crate::i18n::pick(
            format!("Navidrome 响应读取失败: {e}"),
            format!("Failed to read Navidrome response: {e}"),
        )
    })?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        crate::i18n::pick(
            format!("Navidrome 响应解析失败: {e}"),
            format!("Failed to parse Navidrome response: {e}"),
        )
    })?;
    let status = v
        .pointer("/subsonic-response/status")
        .and_then(|s| s.as_str());
    if status != Some("ok") {
        let msg = v
            .pointer("/subsonic-response/error/message")
            .and_then(|m| m.as_str())
            .unwrap_or_else(|| crate::i18n::pick("未知错误", "Unknown error"));
        return Err(crate::i18n::pick(
            format!("Navidrome 错误: {msg}"),
            format!("Navidrome error: {msg}"),
        ));
    }
    Ok(v)
}

// ---------- 数据模型 ----------

pub const SONG_PAGE_SIZE: usize = 500;
const ALBUM_PAGE_SIZE: usize = 500;
const ALBUM_MAX_PAGES: usize = 40;

/// 全曲库分页（search3 空查询返回全部歌曲，单页最多 500 首）
pub fn search_all(
    server: &str,
    username: &str,
    _password: &str,
    offset: u64,
) -> Result<serde_json::Value, String> {
    let extra =
        format!("query=&songCount={SONG_PAGE_SIZE}&artistCount=0&albumCount=0&songOffset={offset}");
    get_json(server, username, "search3", &extra)
}

/// 探测服务器曲库总曲目数（Navidrome / OpenSubsonic 的 `getScanStatus.count`；不支持时静默返回 None）
pub fn library_song_total(server: &str, username: &str) -> Option<u64> {
    let v = get_json(server, username, "getScanStatus", "").ok()?;
    v.pointer("/subsonic-response/scanStatus/count")
        .and_then(|x| x.as_u64())
        .filter(|&c| c > 0)
}

pub fn get_password_pub(server: &str, username: &str) -> Result<String, String> {
    get_password(server, username)
}

pub fn song_from_pub(
    v: &serde_json::Value,
    server: &str,
    username: &str,
    password: &str,
) -> NdSong {
    song_from(v, server, username, password)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NdSong {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// 秒
    pub duration: u64,
    pub cover_url: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NdAlbum {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub cover_url: String,
    pub song_count: u64,
    pub duration: u64,
}

fn jstr(v: &serde_json::Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| {
            x.as_str()
                .map(|s| s.to_string())
                .or_else(|| x.as_i64().map(|n| n.to_string()))
        })
        .unwrap_or_default()
}

fn jnum(v: &serde_json::Value, key: &str) -> u64 {
    v.get(key).and_then(|x| x.as_u64()).unwrap_or(0)
}

// Scope all new song/album/cover references, including playlist and lyric keys.
// Unqualified IDs remain readable for old installations.
fn scoped_id(server: &str, username: &str, id: &str) -> String {
    use sha2::{Digest, Sha256};
    if id.is_empty() {
        return String::new();
    }
    let scope = Sha256::digest(format!("{}\0{}", norm_base(server), username.trim()));
    format!("rmnd1-{scope:x}-{id}")
}

fn remote_id<'a>(server: &str, username: &str, id: &'a str) -> Result<&'a str, String> {
    let Some(s) = id.strip_prefix("rmnd1-") else { return Ok(id) };
    let Some((scope, raw)) = s.split_once('-') else { return Ok(id) };
    if scope.len() != 64 || !scope.bytes().all(|b| b.is_ascii_hexdigit()) { return Ok(id); }
    if scoped_id(server, username, raw) != id {
        return Err(crate::i18n::pick(
            "此曲目属于另一 Navidrome 账号或服务器",
            "Different Navidrome account or server",
        )
        .into());
    }
    Ok(raw)
}

#[test]
fn isolates_navidrome_library_ids() {
    let id = scoped_id("https://one.test", "a", "1-2");
    assert_eq!(remote_id("https://one.test/", "a", &id).unwrap(), "1-2");
    assert!(remote_id("https://two.test", "a", &id).is_err());
    assert!(remote_id("https://one.test", "b", &id).is_err());
    assert_eq!(remote_id("https://one.test", "a", "old").unwrap(), "old");
}

fn song_from(v: &serde_json::Value, server: &str, username: &str, password: &str) -> NdSong {
    let cover_art = jstr(v, "coverArt");
    NdSong {
        id: scoped_id(server, username, &jstr(v, "id")),
        title: jstr(v, "title"),
        artist: jstr(v, "artist"),
        album: jstr(v, "album"),
        duration: jnum(v, "duration"),
        cover_url: cover_art_url(server, username, password, &cover_art),
    }
}

fn album_from(v: &serde_json::Value, server: &str, username: &str, password: &str) -> NdAlbum {
    let cover_art = jstr(v, "coverArt");
    NdAlbum {
        id: scoped_id(server, username, &jstr(v, "id")),
        name: jstr(v, "name")
            .is_empty()
            .then_some(())
            .map_or_else(|| jstr(v, "name"), |_| jstr(v, "album")),
        artist: jstr(v, "artist"),
        cover_url: cover_art_url(server, username, password, &cover_art),
        song_count: jnum(v, "songCount"),
        duration: jnum(v, "duration"),
    }
}

// ---------- API ----------

/// 连接测试 + 取用户信息
pub fn ping(server: &str, username: &str, password: &str) -> Result<(), String> {
    let base = norm_base(server);
    let salt = rand_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    let url = format!(
        "{base}/rest/ping?u={}&t={token}&s={salt}&v={API_VER}&c={CLIENT}&f=json",
        enc(username)
    );
    let resp = crate::net::call_direct_then_proxy(&url, TIMEOUT, |agent| {
        agent.get(&url).timeout(TIMEOUT).call()
    })
    .map_err(|e| {
        let msg = crate::net::sanitize_err(&e);
        crate::i18n::pick(
            format!("无法连接服务器: {msg}"),
            format!("Unable to connect to server: {msg}"),
        )
    })?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        crate::i18n::pick(
            format!("响应解析失败: {e}"),
            format!("Failed to parse response: {e}"),
        )
    })?;
    if v.pointer("/subsonic-response/status")
        .and_then(|s| s.as_str())
        != Some("ok")
    {
        let msg = v
            .pointer("/subsonic-response/error/message")
            .and_then(|m| m.as_str())
            .unwrap_or_else(|| {
                crate::i18n::pick(
                    "认证失败或服务器错误",
                    "Authentication failed or server error",
                )
            });
        return Err(msg.to_string());
    }
    Ok(())
}

/// 搜索歌曲（search3）
pub fn search_songs(server: &str, username: &str, query: &str) -> Result<Vec<NdSong>, String> {
    let password = get_password(server, username)?;
    let extra = format!(
        "query={}&songCount=300&artistCount=0&albumCount=0",
        enc(query)
    );
    let v = get_json(server, username, "search3", &extra)?;
    let empty = Vec::new();
    let songs = v
        .pointer("/subsonic-response/searchResult3/song")
        .and_then(|x| x.as_array())
        .unwrap_or(&empty);
    Ok(songs
        .iter()
        .map(|s| song_from(s, server, username, &password))
        .collect())
}

/// 专辑列表（字母序自动分页拉全，突破单页 300/500 张限制）
pub fn album_list(server: &str, username: &str) -> Result<Vec<NdAlbum>, String> {
    let password = get_password(server, username)?;
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for page in 0..ALBUM_MAX_PAGES {
        let offset = page * ALBUM_PAGE_SIZE;
        let extra = format!("type=alphabeticalByName&size={ALBUM_PAGE_SIZE}&offset={offset}");
        let v = match get_json(server, username, "getAlbumList2", &extra) {
            Ok(v) => v,
            Err(e) if page == 0 => return Err(e),
            Err(_) => break,
        };
        let Some(albums) = v
            .pointer("/subsonic-response/albumList2/album")
            .and_then(|x| x.as_array())
        else {
            break;
        };
        let batch_len = albums.len();
        if batch_len == 0 {
            break;
        }
        let mut added = 0usize;
        for a in albums {
            let parsed = album_from(a, server, username, &password);
            if !parsed.id.is_empty() && seen.insert(parsed.id.clone()) {
                out.push(parsed);
                added += 1;
            }
        }
        if batch_len < ALBUM_PAGE_SIZE || added == 0 {
            break;
        }
    }
    Ok(out)
}

/// 专辑详情 + 曲目
pub fn album_songs(
    server: &str,
    username: &str,
    id: &str,
) -> Result<(String, String, Vec<NdSong>), String> {
    let password = get_password(server, username)?;
    let extra = format!("id={}", enc(remote_id(server, username, id)?));
    let v = get_json(server, username, "getAlbum", &extra)?;
    let album = v
        .pointer("/subsonic-response/album")
        .ok_or_else(|| crate::i18n::pick("专辑不存在", "Album not found").to_string())?;
    let empty = Vec::new();
    let songs = album
        .get("song")
        .and_then(|x| x.as_array())
        .unwrap_or(&empty);
    Ok((
        jstr(album, "name"),
        jstr(album, "artist"),
        songs
            .iter()
            .map(|s| song_from(s, server, username, &password))
            .collect(),
    ))
}

/// 播放流地址（带鉴权，直接喂给播放引擎）
pub fn stream_url(server: &str, username: &str, id: &str) -> Result<String, String> {
    let id = remote_id(server, username, id)?;
    let base = norm_base(server);
    let password = get_password(server, username)?;
    let salt = rand_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    Ok(format!(
        "{base}/rest/stream?u={}&t={token}&s={salt}&v={API_VER}&c={CLIENT}&f=json&id={}",
        enc(username),
        enc(id)
    ))
}

/// 进程内固定封面鉴权盐：同专辑多曲共享完全一致的 URL，确保前后端封面缓存 100% 命中
fn cover_session_salt() -> &'static str {
    static SALT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    SALT.get_or_init(rand_salt)
}

/// 封面图逻辑标识（不携带鉴权凭据，严禁把 Subsonic u/t/s 写入前端 DOM 或明文 SQLite；
/// 实际下载由后端 `fetch_cover` / `extract_cover_palette` / `smtc` 临时从凭据管理器签名）
pub fn cover_art_url(server: &str, username: &str, _password: &str, cover_art: &str) -> String {
    if cover_art.is_empty() {
        return String::new();
    }
    format!("nd-cover://{}", scoped_id(server, username, cover_art))
}

/// 后端内部解析 `nd-cover://<coverArtId>` 为实时签名后的 Subsonic getCoverArt URL（仅在内存短暂使用）
pub fn resolve_cover_url(
    server: &str,
    username: &str,
    cover_art_id: &str,
) -> Result<String, String> {
    let base = norm_base(server);
    if base.is_empty() || username.trim().is_empty() || cover_art_id.trim().is_empty() {
        return Err(crate::i18n::pick(
            "Navidrome 封面信息不完整",
            "Incomplete Navidrome cover info",
        )
        .into());
    }
    let password = get_password(server, username)?;
    let salt = cover_session_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    Ok(format!(
        "{base}/rest/getCoverArt?u={}&t={token}&s={salt}&v={API_VER}&c={CLIENT}&id={}",
        enc(username),
        enc(remote_id(server, username, cover_art_id.trim())?)
    ))
}

/// 歌词：优先 OpenSubsonic getLyricsBySongId（Navidrome 0.54+ 支持同步歌词），
/// 空则回落旧版 getLyrics（按歌手+曲名模糊匹配，纯文本）
pub fn lyrics(
    server: &str,
    username: &str,
    id: &str,
) -> Result<crate::models::LyricsPayload, String> {
    let id = remote_id(server, username, id)?;
    let password = get_password(server, username)?;
    let base = norm_base(server);

    // 1) getLyricsBySongId
    eprintln!("[nd-lyric] id={id}");
    let salt = rand_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    let url = format!(
        "{base}/rest/getLyricsBySongId?u={}&t={token}&s={salt}&v={API_VER}&c={CLIENT}&f=json&id={}",
        enc(username),
        enc(id)
    );
    if let Ok(resp) = crate::net::call_direct_then_proxy(&url, TIMEOUT, |agent| {
        agent.get(&url).timeout(TIMEOUT).call()
    }) {
        if let Ok(text) = resp.into_string() {
            eprintln!(
                "[nd-lyric] bySongId 响应: {}",
                text.chars().take(300).collect::<String>()
            );
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let sl = v.pointer("/subsonic-response/lyricsList/structuredLyrics/0");
                if let Some(sl) = sl {
                    let offset = sl.get("offset").and_then(|x| x.as_i64()).unwrap_or(0);
                    let synced = sl.get("synced").and_then(|x| x.as_bool()).unwrap_or(false);
                    let empty = Vec::new();
                    let lines = sl.get("line").and_then(|x| x.as_array()).unwrap_or(&empty);
                    if synced && !lines.is_empty() {
                        let out: Vec<crate::models::LyricLine> = lines
                            .iter()
                            .filter_map(|l| {
                                let raw_start = l.get("start").and_then(|x| x.as_i64())?;
                                let start = (raw_start + offset).max(0) as u64;
                                let value = l.get("value").and_then(|x| x.as_str())?.to_string();
                                Some(crate::models::LyricLine {
                                    time_ms: Some(start),
                                    text: value,
                                    words: None,
                                    trans: None,
                                })
                            })
                            .collect();
                        if !out.is_empty() {
                            return Ok(crate::models::LyricsPayload::new(true, out));
                        }
                    } else {
                        // 非同步歌词：拼成纯文本
                        let text = lines
                            .iter()
                            .filter_map(|l| l.get("value").and_then(|x| x.as_str()))
                            .collect::<Vec<_>>()
                            .join(
                                "
",
                            );
                        if !text.trim().is_empty() {
                            let p = crate::lyrics::parse(&text);
                            return Ok(crate::models::LyricsPayload::new(p.synced, p.lines));
                        }
                    }
                }
            }
        }
    }

    eprintln!("[nd-lyric] bySongId 无歌词，走旧版回退");
    // 2) 旧版 getLyrics：需要歌手+曲名，先 getSong 拿元数据
    let salt = rand_salt();
    let token = md5_hex(&format!("{password}{salt}"));
    let url = format!(
        "{base}/rest/getSong?u={}&t={token}&s={salt}&v={API_VER}&c={CLIENT}&f=json&id={}",
        enc(username),
        enc(id)
    );
    if let Ok(resp) = crate::net::call_direct_then_proxy(&url, TIMEOUT, |agent| {
        agent.get(&url).timeout(TIMEOUT).call()
    }) {
        if let Ok(text) = resp.into_string() {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let song = v.pointer("/subsonic-response/song");
                if let Some(song) = song {
                    let artist = jstr(song, "artist");
                    let title = jstr(song, "title");
                    if !artist.is_empty() && !title.is_empty() {
                        let salt2 = rand_salt();
                        let token2 = md5_hex(&format!("{password}{salt2}"));
                        let lurl = format!(
                            "{base}/rest/getLyrics?u={}&t={token2}&s={salt2}&v={API_VER}&c={CLIENT}&f=json&artist={}&title={}",
                            enc(username),
                            enc(&artist),
                            enc(&title)
                        );
                        if let Ok(lresp) =
                            crate::net::call_direct_then_proxy(&lurl, TIMEOUT, |agent| {
                                agent.get(&lurl).timeout(TIMEOUT).call()
                            })
                        {
                            if let Ok(ltext) = lresp.into_string() {
                                eprintln!(
                                    "[nd-lyric] getLyrics 响应: {}",
                                    ltext.chars().take(300).collect::<String>()
                                );
                                if let Ok(lv) = serde_json::from_str::<serde_json::Value>(&ltext) {
                                    if let Some(value) = lv
                                        .pointer("/subsonic-response/lyrics/value")
                                        .and_then(|x| x.as_str())
                                    {
                                        if !value.trim().is_empty() {
                                            let p = crate::lyrics::parse(value);
                                            return Ok(crate::models::LyricsPayload::new(
                                                p.synced, p.lines,
                                            ));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(crate::models::LyricsPayload::new(false, vec![]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn debug_real_lyrics() {
        let db = std::path::PathBuf::from(std::env::var("APPDATA").unwrap())
            .join("com.rustmusic.app")
            .join("library.db");
        let conn =
            rusqlite::Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        let get = |k: &str| -> String {
            conn.query_row("SELECT value FROM settings WHERE key = ?1", [k], |r| {
                r.get::<_, String>(0)
            })
            .unwrap_or_default()
        };
        let server = get("navidrome_server");
        let username = get("navidrome_username");
        println!("server={server} username={username}");
        let payload = lyrics(&server, &username, "434ekWZclWOsrUJsxB2PSd").unwrap();
        println!(
            "payload: synced={} lines={}",
            payload.synced,
            payload.lines.len()
        );
        for l in payload.lines.iter().take(5) {
            println!("  {:?}", l.text);
        }
    }

    #[test]
    fn norm_base_cases() {
        assert_eq!(norm_base("192.168.1.10:4533"), "http://192.168.1.10:4533");
        assert_eq!(norm_base("http://srv:4533/"), "http://srv:4533");
        assert_eq!(
            norm_base("https://music.example.com"),
            "https://music.example.com"
        );
    }

    #[test]
    #[ignore] // 需要网络：Navidrome 官方演示服务器
    fn test_demo_server() {
        let server = "https://demo.navidrome.org";
        let (u, p) = ("demo", "demo");
        save_password(server, u, p).expect("存凭据失败");
        ping(server, u, p).expect("ping 失败");
        let songs = search_songs(server, "demo", "love").expect("search 失败");
        assert!(!songs.is_empty(), "搜索应命中歌曲");
        let albums = album_list(server, "demo").expect("album list 失败");
        assert!(!albums.is_empty(), "专辑列表不应为空");
        let (name, _artist, songs) =
            album_songs(server, "demo", &albums[0].id).expect("album 失败");
        assert!(!songs.is_empty(), "专辑应有曲目");
        let url = stream_url(server, u, &songs[0].id).expect("stream_url 失败");
        let _ = delete_password(server, u);
        let resp = ureq::head(&url).call().expect("流地址请求失败");
        assert!(resp.status() < 400, "流应可访问");
        let _ = name;
    }
}
