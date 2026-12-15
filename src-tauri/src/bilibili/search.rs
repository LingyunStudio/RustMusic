//! B 站关键词视频搜索（WBI 签名）。

use std::time::Duration;

use super::auth::{api_json_auth_ref, login_buvid3, wbi_sign_kv, BiliCookies};
use super::bili_error;
use super::space::parse_length;

/// B 站关键词视频搜索条目（来自 `/x/web-interface/wbi/search/type`）
#[derive(Clone, Debug)]
pub struct BiliSearchVideo {
    pub bvid: String,
    pub title: String,
    pub artist: String,
    pub mid: String,
    pub cover: String,
    pub duration_ms: u64,
    pub play: u64,
    pub created: i64,
}

const SEARCH_TYPE_API: &str = "https://api.bilibili.com/x/web-interface/wbi/search/type";
const SEARCH_REFERER: &str = "https://search.bilibili.com/";

fn normalize_bili_pic(raw: &str) -> String {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Some(rest) = s.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        s.to_string()
    }
}

/// B 站关键词搜索视频（WBI 签名 + buvid3 匿名可用；order: totalrank|click|pubdate|stow）
pub fn search_videos(
    keyword: &str,
    order: &str,
    page: u32,
    cookies: Option<&BiliCookies>,
) -> Result<(Vec<BiliSearchVideo>, u64, bool), String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok((vec![], 0, false));
    }
    let ord = match order {
        "click" | "pubdate" | "stow" => order,
        _ => "totalrank",
    };
    let pn = page.clamp(1, 50);
    let page_size = 20u64;
    let signed = wbi_sign_kv(vec![
        ("keyword".into(), kw.to_string()),
        ("order".into(), ord.to_string()),
        ("page".into(), pn.to_string()),
        ("page_size".into(), page_size.to_string()),
        ("search_type".into(), "video".into()),
    ])?;

    // 确保匿名请求也携带有效 buvid3，否则搜索接口易返回 -412 风控
    let anon_cookie;
    let effective_cookie = match cookies {
        Some(c) if !c.is_empty() => Some(c),
        _ => {
            anon_cookie = BiliCookies {
                sessdata: String::new(),
                buvid3: login_buvid3(),
            };
            if anon_cookie.is_empty() {
                None
            } else {
                Some(&anon_cookie)
            }
        }
    };

    let mut v = api_json_auth_ref(
        &format!("{SEARCH_TYPE_API}?{signed}"),
        effective_cookie,
        SEARCH_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("搜索 B 站视频", "Search Bilibili videos"),
        ));
    }
    // 刚领到的匿名 buvid3 首次打搜索接口偶发返回空结果（冷启动/v_voucher），重试一次即可拿到正常数据
    let first_empty = v["data"]["result"]
        .as_array()
        .map(|a| a.is_empty())
        .unwrap_or(true)
        && v["data"]["numResults"].as_u64().unwrap_or(0) == 0;
    if first_empty {
        std::thread::sleep(Duration::from_millis(250));
        let signed2 = wbi_sign_kv(vec![
            ("keyword".into(), kw.to_string()),
            ("order".into(), ord.to_string()),
            ("page".into(), pn.to_string()),
            ("page_size".into(), page_size.to_string()),
            ("search_type".into(), "video".into()),
        ])?;
        if let Ok(v2) = api_json_auth_ref(
            &format!("{SEARCH_TYPE_API}?{signed2}"),
            effective_cookie,
            SEARCH_REFERER,
        ) {
            if v2["code"].as_i64() == Some(0) {
                v = v2;
            }
        }
    }
    let total = v["data"]["numResults"].as_u64().unwrap_or(0);
    let num_pages = v["data"]["numPages"].as_u64().unwrap_or(0);
    let list = v["data"]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let items: Vec<BiliSearchVideo> = list
        .into_iter()
        .filter_map(|it| {
            let bvid = it["bvid"].as_str().unwrap_or("").trim().to_string();
            if bvid.is_empty() {
                return None;
            }
            let raw_title = it["title"].as_str().unwrap_or("");
            let title = crate::models::clean_lyric_snippet(raw_title);
            let artist = it["author"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_string();
            let mid = it["mid"]
                .as_i64()
                .filter(|&m| m > 0)
                .map(|m| m.to_string())
                .unwrap_or_default();
            let cover = normalize_bili_pic(it["pic"].as_str().unwrap_or(""));
            let duration_ms = parse_length(it["duration"].as_str().unwrap_or(""));
            let play = it["play"]
                .as_u64()
                .or_else(|| it["play"].as_str().and_then(|s| s.parse::<u64>().ok()))
                .unwrap_or(0);
            let created = it["pubdate"].as_i64().unwrap_or(0);
            Some(BiliSearchVideo {
                bvid,
                title,
                artist,
                mid,
                cover,
                duration_ms,
                play,
                created,
            })
        })
        .collect();
    let has_more = if num_pages > 0 {
        (pn as u64) < num_pages
    } else if total > 0 {
        (pn as u64) * page_size < total
    } else {
        items.len() as u64 >= page_size
    };
    let final_total = total.max(items.len() as u64);
    Ok((items, final_total, has_more))
}
