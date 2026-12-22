//! B 站登录用户信息与收藏夹列表。

use super::auth::{api_json_auth_ref, BiliCookies};
use super::bili_error;
use super::space::SpaceVideo;

// ---------- 登录用户的收藏夹 ----------

const NAV_API: &str = "https://api.bilibili.com/x/web-interface/nav";
const FAV_FOLDER_API: &str = "https://api.bilibili.com/x/v3/fav/folder/created/list";
const FAV_RESOURCE_API: &str = "https://api.bilibili.com/x/v3/fav/resource/list";
const FAV_REFERER: &str = "https://space.bilibili.com";

/// 登录用户信息（nav 接口，需有效 SESSDATA）
pub struct NavUser {
    pub mid: String,
    pub uname: String,
    pub face: String,
}

pub fn nav_user(cookies: &BiliCookies) -> Result<NavUser, String> {
    let v = api_json_auth_ref(NAV_API, Some(cookies), "https://www.bilibili.com")?;
    if v["code"].as_i64() != Some(0) {
        return Err(crate::i18n::pick(
            "获取 B 站登录信息失败（登录可能已过期，请重新扫码）",
            "Failed to fetch Bilibili account info (session may have expired, please scan again)",
        )
        .into());
    }
    let mid = v["data"]["mid"].as_u64().unwrap_or(0);
    if mid == 0 {
        return Err(crate::i18n::pick("B 站未登录", "Not signed in to Bilibili").into());
    }
    Ok(NavUser {
        mid: mid.to_string(),
        uname: v["data"]["uname"].as_str().unwrap_or("").to_string(),
        face: v["data"]["face"]
            .as_str()
            .unwrap_or("")
            .replace("http://", "https://"),
    })
}

/// 收藏夹（用户自建）
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavFolder {
    pub id: i64,
    pub title: String,
    pub total: u64,
}

/// 登录用户创建的收藏夹列表（需 SESSDATA，私密收藏夹一并可见）。
/// 同时带回登录用户信息（昵称/头像，供结果区展示）
pub fn fav_folders(cookies: &BiliCookies) -> Result<(NavUser, Vec<FavFolder>), String> {
    let user = nav_user(cookies)?;
    let v = api_json_auth_ref(
        &format!("{FAV_FOLDER_API}?up_mid={}&pn=1&ps=100", user.mid),
        Some(cookies),
        FAV_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取收藏夹列表", "Fetch favorite folders"),
        ));
    }
    let mut out = Vec::new();
    for f in v["data"]["list"].as_array().cloned().unwrap_or_default() {
        let id = f["id"].as_i64().unwrap_or(0);
        let title = f["title"].as_str().unwrap_or("").trim().to_string();
        if id == 0 || title.is_empty() {
            continue;
        }
        out.push(FavFolder {
            id,
            title,
            total: f["media_count"].as_u64().unwrap_or(0),
        });
    }
    Ok((user, out))
}

/// 收藏夹内容分页：只收普通视频（type=2，带 bvid），音频/合集条目不可播。
/// 返回与合集一致的 (条目, 总数, 是否还有更多)
pub fn fav_folder_videos(
    media_id: i64,
    pn: u32,
    cookies: &BiliCookies,
) -> Result<(Vec<SpaceVideo>, u64, bool), String> {
    let v = api_json_auth_ref(
        &format!(
            "{FAV_RESOURCE_API}?media_id={media_id}&pn={pn}&ps=30&keyword=&order=mtime&type=0&tid=0&platform=web"
        ),
        Some(cookies),
        FAV_REFERER,
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(bili_error(
            &v,
            crate::i18n::pick("获取收藏夹内容", "Fetch favorite folder items"),
        ));
    }
    let items: Vec<SpaceVideo> = (v["data"]["medias"].as_array().cloned().unwrap_or_default())
        .iter()
        .filter(|it| it["type"].as_i64() == Some(2))
        .map(|it| SpaceVideo {
            artist: it["upper"]["name"].as_str().unwrap_or_default().to_owned(),
            bvid: it["bv_id"].as_str().unwrap_or("").to_string(),
            title: it["title"].as_str().unwrap_or("").to_string(),
            cover: it["cover"]
                .as_str()
                .unwrap_or("")
                .replace("http://", "https://"),
            duration_ms: (it["duration"].as_u64().unwrap_or(0)) * 1000,
            play: it["cnt_info"]["play"].as_u64().unwrap_or(0),
            created: it["pubdate"].as_i64().unwrap_or(0),
        })
        .filter(|s| !s.bvid.is_empty())
        .collect();
    let total = v["data"]["info"]["media_count"]
        .as_u64()
        .unwrap_or(items.len() as u64);
    let has_more = (pn as u64) * 30 < total;
    Ok((items, total, has_more))
}
