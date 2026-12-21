//! B 站视频字幕拉取、歌词转换、进程内缓存与后台预热。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use serde_json::Value;

use super::auth::{api_json_auth, wbi_sign, BiliCookies};
use super::stream::parse_rid;
use super::{agent, bili_error, PLAYURL_API_WBI, REFERER, UA_WEB};

/// 拉取视频字幕并转成逐行歌词。返回 None = 没有可用字幕。
/// 字幕列表必须登录（匿名/WBI 签名一律返回空），故需传入登录 Cookie。
pub fn subtitle_lyrics(
    bvid: &str,
    cid: &str,
    cookies: Option<&BiliCookies>,
) -> Result<Option<crate::models::LyricsPayload>, String> {
    let signed = wbi_sign(&format!("bvid={bvid}&cid={cid}"))?;
    let v = api_json_auth(&format!("{PLAYURL_API_WBI}?{signed}"), cookies)?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取字幕列表", "Fetch subtitles"),
        ));
    }
    let subs = v["data"]["subtitle"]["subtitles"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if subs.is_empty() {
        return Ok(None);
    }
    // 语言优先级：简中人工 > 简中 AI > 其他
    let pick = subs
        .iter()
        .find(|s| s["lan"].as_str() == Some("zh-Hans"))
        .or_else(|| subs.iter().find(|s| s["lan"].as_str() == Some("zh-CN")))
        .or_else(|| {
            subs.iter()
                .find(|s| s["lan"].as_str().unwrap_or("").starts_with("ai-zh"))
        })
        .or_else(|| {
            subs.iter()
                .find(|s| s["lan"].as_str().unwrap_or("").starts_with("zh"))
        })
        .or_else(|| subs.first());
    let sub_url = pick
        .and_then(|s| s["subtitle_url"].as_str())
        .map(|u| {
            if u.starts_with("//") {
                format!("https:{u}")
            } else {
                u.to_string()
            }
        })
        .ok_or(crate::i18n::pick("字幕项缺少下载地址", "Subtitle entry missing download URL"))?;
    let mut req = agent().get(&sub_url);
    req = req.set("User-Agent", UA_WEB).set("Referer", REFERER);
    let sub: Value = req
        .call()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("下载字幕失败", "Failed to download subtitles")))?
        .into_json()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("解析字幕失败", "Failed to parse subtitles")))?;
    let body = sub["body"].as_array().cloned().unwrap_or_default();
    let mut lines: Vec<crate::models::LyricLine> = body
        .iter()
        .filter_map(|b| {
            let from = b["from"].as_f64()?;
            let text = b["content"].as_str()?.trim().to_string();
            if text.is_empty() {
                return None;
            }
            Some(crate::models::LyricLine {
                time_ms: Some((from * 1000.0).round() as u64),
                text,
                words: None,
                trans: None,
            })
        })
        .collect();
    if lines.is_empty() {
        return Ok(None);
    }
    lines.sort_by_key(|l| l.time_ms.unwrap_or(0));
    Ok(Some(crate::models::LyricsPayload::new(true, lines)))
}

fn lyric_cache() -> &'static Mutex<(HashMap<String, crate::models::LyricsPayload>, Vec<String>)> {
    static CACHE: OnceLock<Mutex<(HashMap<String, crate::models::LyricsPayload>, Vec<String>)>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new((HashMap::new(), Vec::new())))
}

/// 清空进程内 B 站字幕歌词缓存，返回清理条数
pub fn clear_lyric_cache() -> u32 {
    if let Ok(mut g) = lyric_cache().lock() {
        let n = g.0.len() as u32;
        g.0.clear();
        g.1.clear();
        return n;
    }
    0
}

/// 拉取并缓存 B 站字幕歌词（`bilibili_lyric` 命令与播放预热线程共用）。
pub fn cached_lyric_fetch(
    rid: &str,
    sessdata: &str,
    buvid3: &str,
) -> Result<crate::models::LyricsPayload, String> {
    const CACHE_CAP: usize = 128;
    let cache = lyric_cache();
    if let Some(hit) = cache.lock().ok().and_then(|g| g.0.get(rid).cloned()) {
        return Ok(hit);
    }
    let (bvid, cid) = parse_rid(rid)?;
    let c = if sessdata.is_empty() {
        None
    } else {
        Some(BiliCookies {
            sessdata: sessdata.to_string(),
            buvid3: buvid3.to_string(),
        })
    };
    let mut payload = subtitle_lyrics(&bvid, &cid.to_string(), c.as_ref())?
        .unwrap_or(crate::models::LyricsPayload::new(false, vec![]));
    if !payload.lines.is_empty() {
        payload.source = Some("字幕 B站".into());
        if let Ok(mut g) = cache.lock() {
            let (m, order) = &mut *g;
            if !order.contains(&rid.to_string()) {
                order.push(rid.to_string());
                while order.len() > CACHE_CAP {
                    let oldest = order.remove(0);
                    m.remove(&oldest);
                }
            }
            m.insert(rid.to_string(), payload.clone());
        }
    }
    Ok(payload)
}

/// 播放前后台预取字幕（与音频下载并行）：开播时歌词缓存已就绪；失败静默。
pub fn spawn_lyric_warmup(rid: String) {
    std::thread::spawn(move || {
        let sessdata = crate::credentials::get("bili_sessdata").unwrap_or_default();
        let buvid3 = crate::credentials::get("bili_buvid3").unwrap_or_default();
        let _ = cached_lyric_fetch(&rid, &sessdata, &buvid3);
    });
}
