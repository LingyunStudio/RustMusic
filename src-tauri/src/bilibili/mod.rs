//! B 站（哔哩哔哩）视频音频解析、扫码登录、UP 空间、收藏夹与搜索模块。

mod auth;
mod fav;
mod lyric;
mod search;
mod space;
mod stream;

#[allow(unused_imports)]
pub use auth::{login_buvid3, login_qr_check, login_qr_create, BiliCookies, QrPoll};
#[allow(unused_imports)]
pub use fav::{fav_folder_videos, fav_folders, nav_user, FavFolder, NavUser};
#[allow(unused_imports)]
pub use lyric::{cached_lyric_fetch, clear_lyric_cache, spawn_lyric_warmup, subtitle_lyrics};
#[allow(unused_imports)]
pub use search::{search_videos, BiliSearchVideo};
#[allow(unused_imports)]
pub use space::{
    parse_space, space_card, space_season_archives, space_seasons, space_series_archives,
    space_videos, SpaceCollection, SpaceVideo,
};
#[allow(unused_imports)]
pub use stream::{
    audio_stream, looks_like_bili, parse_rid, resolve, resolve_pages, resolve_with_cookies,
    video_rows,
};

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

const SPACE_REFERER: &str = "https://space.bilibili.com/";
const UA_WEB: &str = crate::net::BROWSER_UA;

const VIEW_API: &str = "https://api.bilibili.com/x/web-interface/view";
const PLAYURL_API: &str = "https://api.bilibili.com/x/player/playurl";
const PLAYURL_API_WBI: &str = "https://api.bilibili.com/x/player/wbi/v2";
const REFERER: &str = "https://www.bilibili.com/";


fn agent() -> ureq::Agent {
    // 复用进程级共享直连连接池（支持网络变化时重建自愈）
    crate::net::shared_agent()
}


/// 接口响应内存缓存：B 站风控按请求频率触发（连续请求 412），缓存直接削减请求量
struct CacheEntry {
    value: Value,
    at: Instant,
}

/// view/playurl 响应 TTL：视频元数据稳定（30min）；音频直链本身有效期数小时（10min）
fn cache_ttl_for(url: &str) -> Option<Duration> {
    if url.contains("/player/playurl") {
        Some(Duration::from_secs(10 * 60))
    } else if url.contains("/web-interface/view") {
        Some(Duration::from_secs(30 * 60))
    } else {
        None
    }
}

/// 缓存容量上限：超限淘汰最旧条目。TTL 过期条目不会被读，但若不删除会永久驻留
/// （每次播放/搜索都会产生新条目），长会话下无上限增长
const CACHE_CAP: usize = 256;

fn with_cache<T>(f: impl FnOnce(&mut HashMap<String, CacheEntry>) -> T) -> Option<T> {
    static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache.lock().ok()?;
    Some(f(&mut guard))
}

fn cache_get(url: &str) -> Option<Value> {
    let ttl = cache_ttl_for(url)?;
    // 读到过期条目顺手删除：直链按 cid 各异，不清会越积越多
    with_cache(|map| match map.get(url) {
        Some(e) if e.at.elapsed() < ttl => Some(Some(e.value.clone())),
        Some(_) => {
            map.remove(url);
            Some(None)
        }
        None => Some(None),
    })?
    .flatten()
}

fn cache_put(url: &str, v: Value) {
    // 只有带 TTL 的响应会被 cache_get 读回；其余（搜索/字幕/用户数据等）
    // 存了也不会被读，纯属驻留浪费——这些请求体量大且永不淘汰
    if cache_ttl_for(url).is_none() {
        return;
    }
    with_cache(|map| {
        // 先清过期，再按插入时间淘汰最旧，保证 map 有界
        map.retain(|_, e| e.at.elapsed() < Duration::from_secs(30 * 60));
        while map.len() >= CACHE_CAP {
            if let Some(oldest) = map.iter().min_by_key(|(_, e)| e.at).map(|(k, _)| k.clone()) {
                map.remove(&oldest);
            } else {
                break;
            }
        }
        map.insert(
            url.to_string(),
            CacheEntry {
                value: v,
                at: Instant::now(),
            },
        );
    });
}

/// 请求 B 站 API 并解析为 JSON。
/// 不携带任何伪装头：实测裸请求最稳——B 站风控会识别"浏览器 UA/Referer 但
/// TLS 指纹非浏览器"的请求并返回 412，裸请求反而稳定放行。
/// 对 412/352 风控（HTTP 或 JSON code）做退避重试，view/playurl 响应做内存缓存。
fn api_json(url: &str) -> Result<Value, String> {
    if let Some(v) = cache_get(url) {
        return Ok(v);
    }
    let mut last_err = String::new();
    for attempt in 0..3u32 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(1000 * attempt as u64));
        }
        let resp = match agent().get(url).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, _)) => {
                if (code == 412 || code == 352) && attempt < 3 {
                    last_err = format!("HTTP {code}");
                    continue;
                }
                return Err(crate::i18n::pick(
                    format!("请求 B 站接口失败: HTTP {code}"),
                    format!("Bilibili API request failed: HTTP {code}"),
                ));
            }
            Err(e) => {
                return Err(crate::i18n::pick(
                    format!("请求 B 站接口失败: {e}"),
                    format!("Bilibili API request failed: {e}"),
                ))
            }
        };
        let v: Value = resp.into_json().map_err(|e| {
            crate::i18n::pick(
                format!("解析 B 站接口响应失败: {e}"),
                format!("Failed to parse Bilibili API response: {e}"),
            )
        })?;
        let code = v["code"].as_i64().unwrap_or(0);
        if (code == -412 || code == -352) && attempt < 3 {
            last_err = crate::i18n::pick(
                format!("接口风控 code {code}"),
                format!("rate limited code {code}"),
            );
            continue;
        }
        if code == 0 {
            cache_put(url, v.clone());
        }
        return Ok(v);
    }
    Err(crate::i18n::pick(
        format!("请求 B 站接口失败（{last_err}），请稍后重试"),
        format!("Bilibili API request failed ({last_err}); please try again later"),
    ))
}

/// 统一把 B 站业务错误码转成用户可读的提示
fn bili_error(v: &Value, ctx: &str) -> String {
    let code = v["code"].as_i64().unwrap_or(-1);
    let msg = v["message"].as_str().unwrap_or("");
    match code {
        -404 => crate::i18n::pick(
            format!("{ctx}：视频不存在或已被删除"),
            format!("{ctx}: video not found or deleted"),
        ),
        62002 => crate::i18n::pick(
            format!("{ctx}：稿件不可见"),
            format!("{ctx}: video is unavailable"),
        ),
        62012 => crate::i18n::pick(
            format!("{ctx}：该视频仅 UP 主自己可见"),
            format!("{ctx}: video is private to the uploader"),
        ),
        -403 => crate::i18n::pick(
            format!("{ctx}：无权访问（可能需要大会员或已下架）"),
            format!("{ctx}: access denied (membership required or removed)"),
        ),
        _ => crate::i18n::pick(
            format!("{ctx}失败（code {code}）：{msg}"),
            format!("{ctx} failed (code {code}): {msg}"),
        ),
    }
}

#[cfg(test)]
mod login_tests {
    use super::*;

    #[test]
    #[ignore]
    fn live_bili_search_videos() {
        let (items, total, has_more) =
            search_videos("周杰伦 晴天", "totalrank", 1, None).expect("bili search failed");
        println!(
            "Bilibili search OK: total={total}, got={}, has_more={has_more}",
            items.len()
        );
        assert!(!items.is_empty(), "search returned 0 items");
        println!(
            "first: '{}' by '{}' (mid={}, bvid={}, dur={}ms, play={})",
            items[0].title, items[0].artist, items[0].mid, items[0].bvid, items[0].duration_ms, items[0].play
        );
        assert!(!items[0].title.contains("<em"));
        assert!(items[0].cover.starts_with("https://") || items[0].cover.is_empty());
        // Verify sort order + page 2 also work cleanly
        let (items2, _, _) =
            search_videos("周杰伦 晴天", "click", 2, None).expect("bili search page 2 failed");
        assert!(!items2.is_empty(), "page 2 returned 0 items");
    }

    /// 实证：生成二维码后连续轮询，应持续 waiting（86101）而非 expired（86038）。
    #[test]
    #[ignore]
    fn qr_generate_poll_waiting() {
        let (key, qr) = login_qr_create().expect("生成失败");
        println!("qr prefix: {}", &qr[..40.min(qr.len())]);
        for i in 0..4 {
            let r = login_qr_check(&key).expect("轮询失败");
            println!("poll {}: status={}", i, r.status);
            assert_eq!(r.status, "waiting", "第 {i} 次轮询应为 waiting");
            std::thread::sleep(Duration::from_secs(2));
        }
    }

    /// 空间模块：card + 投稿列表（最新/播放排序）+ 合集列表。
    /// 匿名在连续调用下会被风控，用应用已保存的登录态跑。
    #[test]
    #[ignore]
    fn e2e_space() {
        // 从应用库读登录 cookie（未登录也能跑，只是可能撞风控）
        let cookies = (|| -> Option<BiliCookies> {
            let db = std::env::var("APPDATA").ok()?;
            let conn = rusqlite::Connection::open_with_flags(
                std::path::Path::new(&db).join("com.rustmusic.app/library.db"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .ok()?;
            let get = |k: &str| -> String {
                conn.query_row("SELECT value FROM settings WHERE key = ?1", [k], |r| {
                    r.get(0)
                })
                .unwrap_or_default()
            };
            let sessdata = get("bili_sessdata");
            if sessdata.is_empty() {
                return None;
            }
            Some(BiliCookies {
                sessdata,
                buvid3: get("bili_buvid3"),
            })
        })();
        let mid = parse_space("https://space.bilibili.com/229733301").expect("解析 mid 失败");
        let (name, _face, fans, total) = space_card(&mid).expect("card 失败");
        println!("card: {name} {fans} total={total}");
        let (rows, _t, has_more) =
            space_videos(&mid, "pubdate", 1, cookies.as_ref()).expect("列表失败");
        assert!(!rows.is_empty(), "应有视频");
        assert!(has_more, "629 个视频第一页应有更多");
        assert!(!rows[0].title.is_empty());
        assert!(rows[0].duration_ms > 0, "时长解析: {:?}", rows[0]);
        println!("pubdate first: {} play={}", rows[0].title, rows[0].play);
        let (rows2, _t2, _h2) =
            space_videos(&mid, "click", 1, cookies.as_ref()).expect("播放排序失败");
        assert!(!rows2.is_empty());
        println!("click first: {} play={}", rows2[0].title, rows2[0].play);
        let seasons = space_seasons(&mid, cookies.as_ref()).expect("合集失败");
        println!("collections: {}", seasons.len());
    }

    /// EOS 实证：完整解码缓存里真实播放过的 m4s 到末尾，迭代器必须干净终止
    /// （EOS 坏了的表现恰是：歌放完了但 ended 事件不触发 → 不自动切下一首）。
    #[test]
    #[ignore]
    fn e2e_symdec_eos_terminates() {
        let dir = std::env::var("APPDATA").unwrap();
        let dir = std::path::Path::new(&dir).join("com.rustmusic.app/downloads");
        let mut found = None;
        for e in std::fs::read_dir(&dir).expect("downloads 目录").flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("m4s") {
                found = Some(p);
                break;
            }
        }
        let path = found.expect("缓存里没有 m4s");
        println!("file: {}", path.display());
        use rodio::Source as _;
        let mut src =
            crate::symdec::SymphoniaSource::open(path.to_str().unwrap()).expect("打开失败");
        let (sr, ch) = (src.sample_rate().get(), src.channels().get());
        let mut n: u64 = 0;
        for s in src.by_ref() {
            let _ = s;
            n += 1;
        }
        let secs = n as f64 / (sr as f64 * ch as f64);
        println!("eos ok: samples={n} ≈{secs:.1}s (sr={sr} ch={ch})");
        assert!(secs > 30.0, "解码时长异常偏短: {secs:.1}s");
    }

    /// 自动连播链路实证：空间列表首行（裸 BV rid）→ parse_rid（查 cid）
    /// → audio_stream（直链）。自动切歌时每首都走这条，任何一环失败即断链。
    #[test]
    #[ignore]
    fn e2e_bare_bv_autonext_chain() {
        // 读应用登录态（匿名会撞风控）
        let cookies = (|| -> Option<BiliCookies> {
            let db = std::env::var("APPDATA").ok()?;
            let conn = rusqlite::Connection::open_with_flags(
                std::path::Path::new(&db).join("com.rustmusic.app/library.db"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .ok()?;
            let get = |k: &str| -> String {
                conn.query_row("SELECT value FROM settings WHERE key = ?1", [k], |r| {
                    r.get(0)
                })
                .unwrap_or_default()
            };
            let sessdata = get("bili_sessdata");
            if sessdata.is_empty() {
                return None;
            }
            Some(BiliCookies {
                sessdata,
                buvid3: get("bili_buvid3"),
            })
        })();
        let mid = parse_space("https://space.bilibili.com/229733301").expect("解析 mid 失败");
        let (rows, _t, _h) = space_videos(&mid, "pubdate", 1, cookies.as_ref()).expect("列表失败");
        assert!(rows.len() >= 2, "至少两首才能验证连播");
        for r in rows.iter().take(2) {
            println!("--- rid={}", r.bvid);
            let (bvid, cid) = parse_rid(&r.bvid).expect("parse_rid 失败");
            println!("    cid={cid}");
            let (url, _q) = audio_stream(&bvid, cid, None).expect("audio_stream 失败");
            println!("    audio ok: {}...", &url[..40.min(url.len())]);
            // 第二首应命中 bvid→cid 缓存（同进程内无重复网络调用）
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// 端到端（需联网）：解析用户给的示例视频 → 拿音频直链 → 下载到临时文件
    /// → SymphoniaSource 解码，验证真实音频数据。
    #[test]
    #[ignore] // cargo test -- --ignored
    fn e2e_resolve_download_decode() {
        // 1. 多P/单P解析 + 分P展开
        let rows = resolve_pages("https://www.bilibili.com/video/BV1PFe26bEzt?t=185.7")
            .expect("resolve_pages 失败");
        assert!(!rows.is_empty(), "至少解析出一个分P");
        assert!(
            rows[0].0.starts_with("bili://"),
            "存储链接应为 bili:// 协议"
        );

        // 2. 播放解析：直链 + 元数据
        let (audio_url, info) = resolve(&rows[0].0)
            .expect("resolve 失败")
            .expect("应为 B 站链接");
        assert!(audio_url.starts_with("https://"), "音频直链: {audio_url}");
        assert!(!info.title.is_empty(), "标题: {}", info.title);
        assert!(!info.artist.is_empty(), "UP主: {}", info.artist);
        assert!(info.duration_ms > 0, "时长: {}", info.duration_ms);
        assert!(info.qid.is_some(), "缓存键载体 qid: {:?}", info.qid);
        assert_eq!(info.kind, "bilibili");

        // 3. CDN 下载（引擎同款：带 Referer/UA，部分边缘节点裸请求 403）
        const CDN_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
        let resp = agent()
            .get(&audio_url)
            .set("Referer", "https://www.bilibili.com/")
            .set("User-Agent", CDN_UA)
            .call()
            .expect("CDN 下载失败");
        let mut buf = Vec::new();
        // 必须完整下载：fMP4 的 sidx 引用全文件偏移，截断文件探针会报 end of stream
        resp.into_reader()
            .read_to_end(&mut buf)
            .expect("读取音频流失败");
        assert!(
            buf.len() > 2 * 1024 * 1024,
            "音频流过短: {} 字节",
            buf.len()
        );
        assert_eq!(&buf[4..8], b"ftyp", "应为 MP4 容器");

        // 4. 缓存为 m4s 并用引擎同款解码源验证
        let tmp = std::env::temp_dir().join("rustmusic_bili_test.m4s");
        std::fs::write(&tmp, &buf).unwrap();
        let path = tmp.to_string_lossy().into_owned();
        let mut src =
            crate::symdec::SymphoniaSource::open(&path).expect("SymphoniaSource 打开失败");
        let mut n = 0usize;
        let mut peak = 0f32;
        for s in src.by_ref() {
            let a = s.abs();
            if a > peak {
                peak = a;
            }
            n += 1;
            if n >= 3_000_000 {
                break;
            }
        }
        let _ = std::fs::remove_file(&tmp);
        assert!(n > 2_000_000, "解码样本过少: {n}");
        assert!(peak > 0.05, "峰值过低: {peak}");
        println!(
            "e2e ok: samples={n} peak={peak:.3} title={} dur={}ms",
            info.title, info.duration_ms
        );
    }
}
