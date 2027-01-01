//! B 站视频解析、分 P 枚举与 DASH 音频直链获取。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use serde_json::Value;

use crate::engine::TrackInfo;

use super::auth::{api_json_auth, BiliCookies};
use super::{agent, api_json, bili_error, cache_get, cache_put, PLAYURL_API, VIEW_API};

/// 音频流偏好档（DASH id，高 → 低）：30280=192kbps、30232=132kbps、30216=64kbps。
/// 30250（杜比）/30251（Hi-Res FLAC）现有解码链不支持，跳过。
const AUDIO_PREF: &[i64] = &[30280, 30232, 30216];

/// 多P视频一次最多加入的分P数（防止超长合集刷爆列表）
const MAX_PAGES: usize = 100;

fn re_bv() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"BV[0-9A-Za-z]{10}").unwrap())
}

fn re_av() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"(?i)\bav([0-9]+)").unwrap())
}

fn re_page() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"[?&]p=([0-9]+)").unwrap())
}

/// 判断输入是否 B 站视频（完整链接 / b23.tv 短链 / BV 号 / av 号 / bili:// 存储链接）。
/// av 号只在明确 B 站语境下匹配，避免误伤含 "av+数字" 的普通链接。
pub fn looks_like_bili(input: &str) -> bool {
    let s = input.trim();
    let l = s.to_lowercase();
    if l.starts_with("bili://") || l.contains("bilibili.com") || l.contains("b23.tv") {
        return true;
    }
    if re_bv().is_match(s) {
        return true;
    }
    re_av().is_match(s) && l.starts_with("av")
}

/// 从输入提取 (bvid 或 aid, 分P页码)。支持完整链接、b23.tv 短链、纯 BV/av 号。
pub(super) fn extract_id(input: &str) -> Result<(String, Option<u32>), String> {
    let mut s = input.trim().to_string();
    // 短链跟随重定向拿真实视频页地址（只取最终 URL，不读响应体）。
    // 不带协议头的 "b23.tv/xxx"（looks_like_bili 放行）补上 https://，
    // 否则 HTTP 客户端无法请求，与 www.bilibili.com 形式行为不一致
    let lower = s.to_ascii_lowercase();
    let is_b23_short = lower.starts_with("https://b23.tv/")
        || lower.starts_with("http://b23.tv/")
        || lower.starts_with("b23.tv/");
    if is_b23_short {
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            s = format!("https://{s}");
        }
        let resp = agent().get(&s).call().map_err(|e| {
            crate::i18n::pick(
                format!("B 站短链解析失败: {e}"),
                format!("Failed to resolve Bilibili short link: {e}"),
            )
        })?;
        s = resp.get_url().to_string();
    }
    let page = re_page()
        .captures(&s)
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|p| *p >= 1);
    if let Some(m) = re_bv().find(&s) {
        return Ok((m.as_str().to_string(), page));
    }
    if let Some(c) = re_av().captures(&s) {
        return Ok((format!("av{}", &c[1]), page));
    }
    Err(crate::i18n::pick(
        "无法从输入中识别 B 站视频（支持 BV 号 / av 号 / 视频链接）",
        "Could not recognize a Bilibili video from input (supports BV / av / video URL)",
    )
    .into())
}

/// view 接口：拿标题 / UP主 / 封面 / 分P列表（免登录可用）
pub(super) fn fetch_view(id: &str) -> Result<Value, String> {
    let query = match id.strip_prefix("av") {
        Some(aid) => format!("aid={aid}"),
        None => format!("bvid={id}"),
    };
    let v = api_json(&format!("{VIEW_API}?{query}"))?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取视频信息", "Fetch video info"),
        ));
    }
    Ok(v["data"].clone())
}

fn quality_label(id: i64) -> String {
    match id {
        30280 => "192k".into(),
        30232 => "132k".into(),
        30216 => "64k".into(),
        other => format!("{other}"),
    }
}

/// 解析内部曲目标识 rid：完整 "BVxxx-cid"，或纯 "BVxxx"（空间列表条目——
/// 播放/取字幕时再查 view 补 cid，bvid→cid 结果进程内缓存）。
pub fn parse_rid(rid: &str) -> Result<(String, i64), String> {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"^(BV[0-9A-Za-z]{10})-([0-9]+)$").unwrap());
    if let Some(c) = re.captures(rid.trim()) {
        let cid = c[2]
            .parse::<i64>()
            .map_err(|_| crate::i18n::pick("B 站曲目 cid 无效", "Invalid Bilibili cid").to_string())?;
        return Ok((c[1].to_string(), cid));
    }
    static RE_BV: OnceLock<regex::Regex> = OnceLock::new();
    let re_bv = RE_BV.get_or_init(|| regex::Regex::new(r"^BV[0-9A-Za-z]{10}$").unwrap());
    let s = rid.trim();
    if re_bv.is_match(s) {
        let bvid = s.to_string();
        static CACHE: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
        let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(m) = cache.lock() {
            if let Some(cid) = m.get(&bvid) {
                return Ok((bvid, *cid));
            }
        }
        let view = fetch_view(&bvid)?;
        let cid = view["cid"]
            .as_i64()
            .ok_or_else(|| crate::i18n::pick("视频缺少 cid", "Video is missing cid"))?;
        if let Ok(mut m) = cache.lock() {
            if m.len() >= 512 {
                m.clear();
            }
            m.insert(bvid.clone(), cid);
        }
        return Ok((bvid, cid));
    }
    Err(crate::i18n::pick(
        "B 站曲目标识无效（应为 BVxxx 或 BVxxx-cid）",
        "Invalid Bilibili track ID (expected BVxxx or BVxxx-cid)",
    )
    .into())
}

/// 取音频直链（bilibili_play / download_online 共用；playurl 响应有 10min 内存缓存）。
/// cookies：登录态请求可拿到大会员专稿/付费音频与更高音质；失败回落匿名
pub fn audio_stream(
    bvid: &str,
    cid: i64,
    cookies: Option<&BiliCookies>,
) -> Result<(String, String), String> {
    fetch_audio(bvid, cid, cookies)
}

/// playurl(fnval=16)：返回 (音频直链, 音质标签)。
fn fetch_audio(
    bvid: &str,
    cid: i64,
    cookies: Option<&BiliCookies>,
) -> Result<(String, String), String> {
    let url = format!("{PLAYURL_API}?bvid={bvid}&cid={cid}&qn=0&fnval=16&fnver=0&fourk=1");
    // 登录态与匿名的响应不同，缓存键必须区分
    let auth = cookies.map(|c| !c.sessdata.is_empty()).unwrap_or(false);
    let cache_key = if auth {
        format!("{url}&auth=1")
    } else {
        url.clone()
    };
    let v = if let Some(hit) = cache_get(&cache_key) {
        hit
    } else if let Some(c) = cookies.filter(|c| !c.sessdata.is_empty()) {
        // 带 cookie 优先；失败回落匿名（匿名裸请求在风控上最稳）。
        // 回落结果不写 auth 缓存键：一次瞬时风控不该把登录用户钉在
        // 匿名（低音质）直链上 10 分钟
        match api_json_auth(&url, Some(c)) {
            Ok(fetched) if fetched["code"].as_i64() == Some(0) => {
                cache_put(&cache_key, fetched.clone());
                fetched
            }
            // 风控/鉴权异常（code != 0）或网络错都不写入 auth 缓存，回落匿名通道
            _ => api_json(&url)?,
        }
    } else {
        api_json(&url)?
    };
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取音频流", "Fetch audio stream"),
        ));
    }
    let data = &v["data"];
    // DASH 音频：按偏好档从高到低选（AAC-LC，symphonia 可直接解）
    if let Some(audio) = data["dash"]["audio"].as_array() {
        for &want in AUDIO_PREF {
            if let Some(a) = audio.iter().find(|a| a["id"].as_i64() == Some(want)) {
                if let Some(u) = a["baseUrl"].as_str() {
                    return Ok((u.to_string(), quality_label(want)));
                }
            }
        }
        // 偏好档都不可用：取第一个 AAC 流兜底
        if let Some(a) = audio.iter().find(|a| {
            a["codecs"]
                .as_str()
                .map(|c| c.starts_with("mp4a"))
                .unwrap_or(false)
        }) {
            if let Some(u) = a["baseUrl"].as_str() {
                let id = a["id"].as_i64().unwrap_or(30216);
                return Ok((u.to_string(), quality_label(id)));
            }
        }
    }
    Err(crate::i18n::pick(
        "该视频没有可用的独立音频流",
        "No standalone audio stream available for this video",
    )
    .into())
}

/// 解析输入为可加入音源列表的条目列表（多P视频每个分P一条）。
/// 返回 (存储链接, 标题)；存储链接用 bili:// 协议，播放时再解析真实音频直链
/// （B 站 CDN 直链带过期签名，不能落库）。
pub fn resolve_pages(input: &str) -> Result<Vec<(String, String)>, String> {
    let (id, _) = extract_id(input)?;
    let view = fetch_view(&id)?;
    let bvid = view["bvid"].as_str().unwrap_or(&id).to_string();
    let title = view["title"]
        .as_str()
        .unwrap_or_else(|| crate::i18n::pick("B站视频", "Bilibili Video"))
        .to_string();
    let mut rows = Vec::new();
    let pages: Vec<Value> = view["pages"].as_array().cloned().unwrap_or_default();
    if pages.len() <= 1 {
        rows.push((format!("bili://{bvid}"), title));
    } else {
        for p in pages.iter().take(MAX_PAGES) {
            let n = p["page"].as_u64().unwrap_or(1);
            let part = p["part"].as_str().unwrap_or("");
            let name = if part.is_empty() {
                format!("{title} P{n}")
            } else {
                format!("{title} P{n}·{part}")
            };
            rows.push((format!("bili://{bvid}?p={n}"), name));
        }
    }
    Ok(rows)
}

/// 播放解析：bili:// 存储链接或用户输入的 B 站链接 → (音频直链, 曲目元信息)。
/// 返回 Ok(None) 表示不是 B 站链接（调用方走原有通用音源逻辑）。
#[allow(dead_code)]
pub fn resolve(input: &str) -> Result<Option<(String, TrackInfo)>, String> {
    resolve_with_cookies(input, None)
}

pub fn resolve_with_cookies(
    input: &str,
    cookies: Option<&BiliCookies>,
) -> Result<Option<(String, TrackInfo)>, String> {
    let s = input.trim();
    // bili://BVxxx?p=N → 还原成视频页链接统一解析
    let stored = match s.strip_prefix("bili://") {
        Some(rest) => format!("https://www.bilibili.com/video/{rest}"),
        None => s.to_string(),
    };
    if !looks_like_bili(&stored) {
        return Ok(None);
    }
    let (id, page) = extract_id(&stored)?;
    let view = fetch_view(&id)?;
    let bvid = view["bvid"].as_str().unwrap_or(&id).to_string();
    let video_title = view["title"]
        .as_str()
        .unwrap_or_else(|| crate::i18n::pick("B站视频", "Bilibili Video"))
        .to_string();
    let artist = view["owner"]["name"]
        .as_str()
        .unwrap_or_else(|| crate::i18n::pick("B站UP主", "Bilibili Uploader"))
        .to_string();
    // 封面统一转 https：WebView 下 http 图片可能被混合内容策略拦截
    let cover = view["pic"]
        .as_str()
        .unwrap_or("")
        .replace("http://", "https://");

    // 定位分P（?p=N，默认 P1）；无 pages 数据时用顶层 cid 兜底
    let pages: Vec<Value> = view["pages"].as_array().cloned().unwrap_or_default();
    let want = page.unwrap_or(1).max(1) as usize;
    let (cid, part, duration_s, multi) = if pages.is_empty() {
        (
            view["cid"].as_i64().ok_or_else(|| {
                crate::i18n::pick("视频信息异常：缺少 cid", "Invalid video info: missing cid")
            })?,
            "",
            view["duration"].as_u64().unwrap_or(0),
            false,
        )
    } else {
        let p = pages.get(want - 1).ok_or_else(|| {
            crate::i18n::pick(
                format!("分P {want} 不存在（该视频共 {} 个分P）", pages.len()),
                format!("Part P{want} not found (video has {} parts)", pages.len()),
            )
        })?;
        (
            p["cid"].as_i64().ok_or_else(|| {
                crate::i18n::pick("分P信息异常：缺少 cid", "Invalid part info: missing cid")
            })?,
            p["part"].as_str().unwrap_or(""),
            p["duration"].as_u64().unwrap_or(0),
            pages.len() > 1,
        )
    };
    let title = if multi {
        if part.is_empty() {
            format!("{video_title} P{want}")
        } else {
            format!("{video_title} P{want}·{part}")
        }
    } else {
        video_title
    };

    let (audio_url, quality) = fetch_audio(&bvid, cid, cookies)?;

    let info = TrackInfo {
        preload_index: None,
        request_id: None,
        id: None,
        kind: "bilibili".into(),
        path: String::new(),
        title,
        artist,
        album: crate::i18n::pick("哔哩哔哩", "Bilibili").into(),
        cover,
        duration_ms: duration_s * 1000,
        nid: None,
        // qid 承载 "bvid-cid" 作缓存键：同一分P同一音质只缓存一份
        //（CDN 直链每次签名都变，不能按 URL 哈希缓存）
        qid: Some(format!("{bvid}-{cid}")),
        kgid: None,
        quality: Some(quality),
    };
    Ok(Some((audio_url, info)))
}

/// rid 为 "BVxxx-cid"。不落库——列表只展示当前解析结果。
/// 返回 (rid, title, artist, cover, duration_ms) 列表。
pub fn video_rows(input: &str) -> Result<Vec<(String, String, String, String, u64)>, String> {
    let (id, _) = extract_id(input)?;
    let view = fetch_view(&id)?;
    let bvid = view["bvid"].as_str().unwrap_or(&id).to_string();
    let artist = view["owner"]["name"]
        .as_str()
        .unwrap_or(crate::i18n::pick("哔哩哔哩", "Bilibili"))
        .to_string();
    let cover = view["pic"]
        .as_str()
        .unwrap_or("")
        .replace("http://", "https://");
    let video_title = view["title"]
        .as_str()
        .unwrap_or(crate::i18n::pick("B站视频", "Bilibili Video"))
        .to_string();
    let pages: Vec<Value> = view["pages"].as_array().cloned().unwrap_or_default();
    let mut rows = Vec::new();
    if pages.len() <= 1 {
        let cid = view["cid"].as_i64().unwrap_or(0);
        let dur = view["duration"].as_u64().unwrap_or(0);
        rows.push((
            format!("{bvid}-{cid}"),
            video_title,
            artist,
            cover,
            dur * 1000,
        ));
    } else {
        for p in pages.iter().take(MAX_PAGES) {
            let n = p["page"].as_u64().unwrap_or(1);
            let cid = p["cid"].as_i64().unwrap_or(0);
            let dur = p["duration"].as_u64().unwrap_or(0);
            let part = p["part"].as_str().unwrap_or("");
            let title = if part.is_empty() {
                format!("{video_title} P{n}")
            } else {
                format!("{video_title} P{n}·{part}")
            };
            rows.push((
                format!("{bvid}-{cid}"),
                title,
                artist.clone(),
                cover.clone(),
                dur * 1000,
            ));
        }
    }
    Ok(rows)
}
