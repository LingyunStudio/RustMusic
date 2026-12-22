//! B 站 UP 主空间信息、投稿列表、合集与系列。

use std::sync::OnceLock;
use serde_json::Value;

use super::auth::{api_json_auth_ref, wbi_sign, BiliCookies};
use super::{api_json, bili_error, SPACE_REFERER};

// ---------- UP 主空间 ----------

const CARD_API: &str = "https://api.bilibili.com/x/web-interface/card";
const SPACE_SEARCH_API: &str = "https://api.bilibili.com/x/space/wbi/arc/search";
const SEASONS_LIST_API: &str = "https://api.bilibili.com/x/polymer/web-space/seasons_series_list";
const SEASON_ARCHIVES_API: &str =
    "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list";
const SERIES_ARCHIVES_API: &str = "https://api.bilibili.com/x/series/archives";

/// 空间视频条目（rid 为纯 bvid，播放时按需解析 cid）
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceVideo {
    pub artist: String,
    pub bvid: String,
    pub title: String,
    pub cover: String,
    pub duration_ms: u64,
    pub play: u64,
    pub created: i64,
}

/// UP 主信息（card 接口，匿名可用）
pub fn space_card(mid: &str) -> Result<(String, String, String, u64), String> {
    let v = api_json(&format!("{CARD_API}?mid={mid}&photo=true"))?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取 UP 主信息", "Fetch uploader info"),
        ));
    }
    let name = v["data"]["card"]["name"]
        .as_str()
        .unwrap_or(crate::i18n::pick("未知UP主", "Unknown Uploader"));
    let face = v["data"]["card"]["face"]
        .as_str()
        .unwrap_or("")
        .replace("http://", "https://");
    let fans = v["data"]["follower"]
        .as_u64()
        .or_else(|| v["data"]["card"]["fans"].as_u64())
        .unwrap_or(0);
    let total = v["data"]["archive_count"].as_u64().unwrap_or(0);
    Ok((name.into(), face, format_fans(fans), total))
}

fn format_fans(n: u64) -> String {
    if n >= 10_000 {
        if crate::i18n::is_en() {
            format!("{:.1}K followers", n as f64 / 1_000.0)
        } else {
            format!("{:.1}万粉丝", n as f64 / 10_000.0)
        }
    } else if crate::i18n::is_en() {
        format!("{n} followers")
    } else {
        format!("{n}粉丝")
    }
}

/// 解析空间输入：完整链接 / 纯 mid 数字
pub fn parse_space(input: &str) -> Result<String, String> {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"space\.bilibili\.com/(\d+)").unwrap());
    if let Some(c) = re.captures(input.trim()) {
        return Ok(c[1].to_string());
    }
    let s = input.trim();
    if !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) {
        return Ok(s.to_string());
    }
    Err(crate::i18n::pick(
        "无法从输入识别 UP 主（支持 space.bilibili.com 链接或纯数字 UID）",
        "Could not recognize uploader from input (supports space.bilibili.com URL or numeric UID)",
    )
    .into())
}

/// "MM:SS" / "HH:MM:SS" → 毫秒
pub(super) fn parse_length(s: &str) -> u64 {
    let parts: Vec<u64> = s.split(':').filter_map(|p| p.parse().ok()).collect();
    match parts.len() {
        2 => (parts[0] * 60 + parts[1]) * 1000,
        3 => (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000,
        _ => 0,
    }
}

fn parse_vlist(v: &Value) -> Vec<SpaceVideo> {
    (v["list"]["vlist"].as_array().cloned().unwrap_or_default())
        .iter()
        .map(|it| SpaceVideo {
            artist: it["author"]
                .as_str()
                .or_else(|| it["owner"]["name"].as_str())
                .or_else(|| it["upper"]["name"].as_str())
                .unwrap_or_default()
                .to_owned(),
            bvid: it["bvid"].as_str().unwrap_or("").to_string(),
            title: it["title"].as_str().unwrap_or("").to_string(),
            cover: it["pic"]
                .as_str()
                .unwrap_or("")
                .replace("http://", "https://"),
            duration_ms: parse_length(it["length"].as_str().unwrap_or("")),
            play: it["play"].as_u64().unwrap_or(0),
            created: it["created"].as_i64().unwrap_or(0),
        })
        .filter(|s| !s.bvid.is_empty())
        .collect()
}

/// UP 主投稿列表（WBI 签名；order: pubdate|click|stow，服务端对全部投稿排序）。
/// stow（最多收藏）匿名会被风控 -352，登录态可用。
pub fn space_videos(
    mid: &str,
    order: &str,
    pn: u32,
    cookies: Option<&BiliCookies>,
) -> Result<(Vec<SpaceVideo>, u64, bool), String> {
    if !matches!(order, "pubdate" | "click" | "stow") {
        return Err(crate::i18n::pick("未知排序方式", "Unknown sort order").into());
    }
    let signed = wbi_sign(&format!("mid={mid}&order={order}&pn={pn}&ps=30"))?;
    let v = api_json_auth_ref(
        &format!("{SPACE_SEARCH_API}?{signed}"),
        cookies,
        SPACE_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        if v["code"].as_i64() == Some(-352) {
            return Err(crate::i18n::pick(
                "按收藏排序需要先登录 B 站（右上角「B站登录」）",
                "Sorting by favorites requires signing in to Bilibili first",
            )
            .into());
        }
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取 UP 主视频列表", "Fetch uploader videos"),
        ));
    }
    let items = parse_vlist(&v["data"]);
    // 新版响应不再带 list.count：total=0 时按“返回满 30 条”判断还有更多
    let total = v["data"]["list"]["count"].as_u64().unwrap_or(0);
    let has_more = if total > 0 {
        (pn as u64) * 30 < total
    } else {
        items.len() as u64 >= 30
    };
    Ok((items, total, has_more))
}

/// 合集/系列条目
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceCollection {
    pub id: i64,
    pub kind: String, // "season" | "series"
    pub title: String,
    pub total: u64,
}

/// UP 主的合集与系列列表（WBI 签名；无合集返回空数组）
pub fn space_seasons(
    mid: &str,
    cookies: Option<&BiliCookies>,
) -> Result<Vec<SpaceCollection>, String> {
    let signed = wbi_sign(&format!("mid={mid}&page_num=1&page_size=20"))?;
    let v = api_json_auth_ref(
        &format!("{SEASONS_LIST_API}?{signed}"),
        cookies,
        SPACE_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取合集列表", "Fetch collections"),
        ));
    }
    let mut out: Vec<SpaceCollection> = Vec::new();
    for s in v["data"]["seasons"].as_array().cloned().unwrap_or_default() {
        out.push(SpaceCollection {
            id: s["season_id"].as_i64().unwrap_or(0),
            kind: "season".into(),
            title: s["name"]
                .as_str()
                .unwrap_or(crate::i18n::pick("合集", "Collection"))
                .to_string(),
            total: s["total"].as_u64().unwrap_or(0),
        });
    }
    for s in v["data"]["series"].as_array().cloned().unwrap_or_default() {
        out.push(SpaceCollection {
            id: s["series_id"].as_i64().unwrap_or(0),
            kind: "series".into(),
            title: s["name"]
                .as_str()
                .unwrap_or(crate::i18n::pick("系列", "Series"))
                .to_string(),
            total: s["total"].as_u64().unwrap_or(0),
        });
    }
    Ok(out)
}

/// 合集（season）视频列表，分页
pub fn space_season_archives(
    mid: &str,
    season_id: i64,
    pn: u32,
    cookies: Option<&BiliCookies>,
) -> Result<(Vec<SpaceVideo>, u64, bool), String> {
    let signed = wbi_sign(&format!(
        "mid={mid}&page_num={pn}&page_size=30&season_id={season_id}"
    ))?;
    let v = api_json_auth_ref(
        &format!("{SEASON_ARCHIVES_API}?{signed}"),
        cookies,
        SPACE_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取合集视频", "Fetch collection videos"),
        ));
    }
    let items: Vec<SpaceVideo> = (v["data"]["archives"]
        .as_array()
        .cloned()
        .unwrap_or_default())
    .iter()
    .map(|it| SpaceVideo {
        artist: it["author"]
            .as_str()
            .or_else(|| it["owner"]["name"].as_str())
            .or_else(|| it["upper"]["name"].as_str())
            .unwrap_or_default()
            .to_owned(),
        bvid: it["bvid"].as_str().unwrap_or("").to_string(),
        title: it["title"].as_str().unwrap_or("").to_string(),
        cover: it["pic"]
            .as_str()
            .unwrap_or("")
            .replace("http://", "https://"),
        duration_ms: (it["duration"].as_u64().unwrap_or(0)) * 1000,
        play: it["stat"]["view"].as_u64().unwrap_or(0),
        created: it["pubdate"].as_i64().unwrap_or(0),
    })
    .filter(|s| !s.bvid.is_empty())
    .collect();
    let total = v["data"]["items_total"]
        .as_u64()
        .unwrap_or(items.len() as u64);
    let has_more = (pn as u64) * 30 < total;
    Ok((items, total, has_more))
}

/// 系列（series）视频列表，分页
pub fn space_series_archives(
    mid: &str,
    series_id: i64,
    pn: u32,
    cookies: Option<&BiliCookies>,
) -> Result<(Vec<SpaceVideo>, u64, bool), String> {
    let v = api_json_auth_ref(
        &format!("{SERIES_ARCHIVES_API}?mid={mid}&pn={pn}&ps=30&series_id={series_id}"),
        cookies,
        SPACE_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取系列视频", "Fetch series videos"),
        ));
    }
    let items: Vec<SpaceVideo> = (v["data"]["archives"]
        .as_array()
        .cloned()
        .unwrap_or_default())
    .iter()
    .map(|it| SpaceVideo {
        artist: it["author"]
            .as_str()
            .or_else(|| it["owner"]["name"].as_str())
            .or_else(|| it["upper"]["name"].as_str())
            .unwrap_or_default()
            .to_owned(),
        bvid: it["bvid"].as_str().unwrap_or("").to_string(),
        title: it["title"].as_str().unwrap_or("").to_string(),
        cover: it["pic"]
            .as_str()
            .unwrap_or("")
            .replace("http://", "https://"),
        duration_ms: (it["duration"].as_u64().unwrap_or(0)) * 1000,
        play: it["stat"]["view"].as_u64().unwrap_or(0),
        created: it["pubdate"].as_i64().unwrap_or(0),
    })
    .filter(|s| !s.bvid.is_empty())
    .collect();
    let total = v["data"]["total"].as_u64().unwrap_or(items.len() as u64);
    let has_more = (pn as u64) * 30 < total;
    Ok((items, total, has_more))
}
