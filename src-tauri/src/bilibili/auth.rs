//! B 站网页扫码登录、Cookie 管理与 WBI 签名请求。

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use serde_json::Value;

use super::{agent, api_json, REFERER, UA_WEB};

// ---------- 登录（网页扫码）----------

const PASSPORT_API: &str = "https://passport.bilibili.com";

/// WBI 签名混淆表（B 站前端 JS 固定常量）
const WBI_TAB: &[usize] = &[
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
    54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

#[derive(Clone, Debug)]
pub struct BiliCookies {
    pub sessdata: String,
    pub buvid3: String,
}

impl BiliCookies {
    pub fn is_empty(&self) -> bool {
        self.sessdata.is_empty() && self.buvid3.is_empty()
    }
    pub fn header(&self) -> String {
        let mut parts = Vec::new();
        if !self.sessdata.is_empty() {
            parts.push(format!("SESSDATA={}", self.sessdata));
        }
        if !self.buvid3.is_empty() {
            parts.push(format!("buvid3={}", self.buvid3));
        }
        parts.join("; ")
    }
}

/// 登录流程的设备指纹（buvid3）：generate 与 poll 必须携带同一个 buvid3
/// （浏览器行为即如此），否则确认事件可能对不上轮询会话。
/// 失败返回空串且**不缓存**：OnceLock 曾把一次网络抖动的空值固化，
/// 此后整个进程扫码登录都不带 buvid3，只能重启恢复
pub fn login_buvid3() -> String {
    static CACHE: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    let slot = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some(v) = guard.as_ref() {
            return v.clone();
        }
    }
    let fetched = api_json_auth("https://api.bilibili.com/x/frontend/finger/spi", None)
        .ok()
        .and_then(|v| v["data"]["b_3"].as_str().map(|s| s.to_string()))
        .unwrap_or_default();
    if !fetched.is_empty() {
        if let Ok(mut guard) = slot.lock() {
            *guard = Some(fetched.clone());
        }
    }
    fetched
}

fn qr_debug_log(msg: &str) {
    #[cfg(debug_assertions)]
    {
        use std::io::Write;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::temp_dir().join("rustmusic_bili_qr.log"))
        {
            let _ = writeln!(f, "{ts} {msg}");
        }
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = msg;
    }
}

/// 生成扫码登录二维码：返回 (qrcode_key, qr_png_data_url)。
/// 匿名可用；二维码内容是 passport 下发的登录页 URL（B 站 App 扫码确认）。
pub fn login_qr_create() -> Result<(String, String), String> {
    let buvid3 = login_buvid3();
    let v = api_json_auth(
        &format!("{PASSPORT_API}/x/passport-login/web/qrcode/generate"),
        Some(&BiliCookies {
            sessdata: String::new(),
            buvid3: buvid3.clone(),
        }),
    )?;
    if v["code"].as_i64() != Some(0) {
        return Err(format!("{}: {v}", crate::i18n::pick("获取登录二维码失败", "Failed to fetch login QR code")));
    }
    let key = v["data"]["qrcode_key"]
        .as_str()
        .ok_or(crate::i18n::pick("登录二维码响应缺少 qrcode_key", "QR code response missing qrcode_key"))?
        .to_string();
    let url = v["data"]["url"]
        .as_str()
        .ok_or(crate::i18n::pick("登录二维码响应缺少 url", "QR code response missing url"))?
        .to_string();
    let code = qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::M)
        .map_err(|e| format!("{}: {e:?}", crate::i18n::pick("生成二维码失败", "Failed to generate QR code")))?;
    let img = code
        .render::<image::Luma<u8>>()
        .quiet_zone(true)
        .min_dimensions(240, 240)
        .build();
    let mut png = Vec::new();
    image::DynamicImage::ImageLuma8(img)
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("编码二维码图片失败", "Failed to encode QR code image")))?;

    let mut b64 = String::new();
    b64_encode_into(&png, &mut b64);
    qr_debug_log(&format!("gen key={key}"));
    Ok((key, format!("data:image/png;base64,{b64}")))
}

fn b64_encode_into(data: &[u8], out: &mut String) {
    const TBL: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TBL[(n >> 18) as usize & 63] as char);
        out.push(TBL[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TBL[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TBL[n as usize & 63] as char
        } else {
            '='
        });
    }
}

#[derive(Clone, Debug)]
pub struct QrPoll {
    /// waiting | scanned | success | expired
    pub status: String,
    pub nickname: Option<String>,
    pub cookies: Option<BiliCookies>,
}

/// 轮询扫码状态。成功时从 data.url 的登录参数里提取 SESSDATA，
/// 并顺手领一个设备指纹 buvid3（后续字幕/播放接口的 cookie 搭档），
/// 再用 nav 接口拿昵称。
pub fn login_qr_check(key: &str) -> Result<QrPoll, String> {
    let buvid3 = login_buvid3();
    // poll 需要自管请求：成功时凭证在 Set-Cookie 头里，api_json_auth 拿不到
    let enc_key = percent_encoding::utf8_percent_encode(key, percent_encoding::NON_ALPHANUMERIC);
    let mut req = agent().get(&format!(
        "{PASSPORT_API}/x/passport-login/web/qrcode/poll?qrcode_key={enc_key}"
    ));
    req = req.set("User-Agent", UA_WEB).set("Referer", REFERER);
    if !buvid3.is_empty() {
        req = req.set("Cookie", &format!("buvid3={buvid3}"));
    }
    let resp = req
        .call()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("登录状态查询失败", "Failed to check login status")))?;
    let set_cookies: Vec<String> = resp
        .all("Set-Cookie")
        .into_iter()
        .map(String::from)
        .collect();
    let v: Value = resp
        .into_json()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("解析登录响应失败", "Failed to parse login response")))?;
    if v["code"].as_i64() != Some(0) {
        return Err(format!("{}: {v}", crate::i18n::pick("登录状态查询失败", "Failed to check login status")));
    }
    let code = v["data"]["code"].as_i64().unwrap_or(-1);
    let key_tail: String = key
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    qr_debug_log(&format!(
        "poll key_tail={} code={} msg={} setcookie_n={} has_url={}",
        key_tail,
        code,
        v["data"]["message"].as_str().unwrap_or(""),
        set_cookies.len(),
        !v["data"]["url"].as_str().unwrap_or("").is_empty()
    ));
    let status = match code {
        0 => "success",
        86090 => "scanned",
        86038 => "expired",
        _ => "waiting",
    };
    if status != "success" {
        return Ok(QrPoll {
            status: status.into(),
            nickname: None,
            cookies: None,
        });
    }
    // 凭证优先从 Set-Cookie 取（官方机制）；data.url 查询串兜底
    let mut sessdata = set_cookies
        .iter()
        .find_map(|c| {
            c.split(';')
                .next()
                .and_then(|seg| seg.trim().strip_prefix("SESSDATA="))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    if sessdata.is_empty() {
        let login_url = v["data"]["url"].as_str().unwrap_or("");
        for pair in login_url.split(['?', '&']) {
            let mut kv = pair.splitn(2, '=');
            if kv.next() == Some("SESSDATA") {
                sessdata = kv.next().unwrap_or("").to_string();
            }
        }
    }
    if sessdata.is_empty() {
        return Err(crate::i18n::pick(
            "登录成功但未取得会话凭证（SESSDATA）",
            "Signed in, but no session credential (SESSDATA) returned",
        )
        .into());
    }
    let cookies = BiliCookies { sessdata, buvid3 };
    let nickname = nav_uname(&cookies);
    Ok(QrPoll {
        status: "success".into(),
        nickname,
        cookies: Some(cookies),
    })
}

/// 当前登录用户昵称（未登录返回 None）
fn nav_uname(cookies: &BiliCookies) -> Option<String> {
    if cookies.is_empty() {
        return None;
    }
    let v = api_json_auth(
        "https://api.bilibili.com/x/web-interface/nav",
        Some(cookies),
    )
    .ok()?;
    let uname = v["data"]["uname"].as_str()?;
    (!uname.is_empty()).then(|| uname.to_string())
}

/// WBI 签名密钥（img+sub 混排前 32 位），缓存 1 小时。
/// 网络请求在锁外进行：nav 接口被风控时退避重试可达数十秒，
/// 持锁请求会把所有需要 WBI 签名的调用（空间/合集/字幕）串行卡死
fn wbi_mixin_key() -> Result<String, String> {
    static CACHE: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();
    let slot = CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = slot
            .lock()
            .map_err(|_| crate::i18n::pick("wbi 缓存锁失败", "Failed to lock WBI cache"))?;
        if let Some((key, at)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(3600) {
                return Ok(key.clone());
            }
        }
    }
    let v = api_json("https://api.bilibili.com/x/web-interface/nav")?;
    let img = v["data"]["wbi_img"]["img_url"]
        .as_str()
        .and_then(|u| u.rsplit('/').next())
        .unwrap_or("")
        .trim_end_matches(".png");
    let sub = v["data"]["wbi_img"]["sub_url"]
        .as_str()
        .and_then(|u| u.rsplit('/').next())
        .unwrap_or("")
        .trim_end_matches(".png");
    if img.is_empty() || sub.is_empty() {
        return Err(crate::i18n::pick("获取 WBI 密钥失败", "Failed to fetch WBI signing keys").into());
    }
    let raw: Vec<u8> = format!("{img}{sub}").into_bytes();
    let mut key = String::new();
    for &i in WBI_TAB {
        if let Some(&c) = raw.get(i) {
            key.push(c as char);
        }
    }
    key.truncate(32);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some((key.clone(), Instant::now()));
    }
    Ok(key)
}

fn md5_hex(s: &str) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

/// 对 player/wbi/v2 的参数做 WBI 签名，返回完整查询串（含 wts/w_rid）
pub(super) fn wbi_sign(params: &str) -> Result<String, String> {
    let key = wbi_mixin_key()?;
    let wts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut pairs: Vec<(String, String)> = params
        .split('&')
        .filter_map(|p| {
            let (k, v) = p.split_once('=')?;
            Some((k.to_string(), v.to_string()))
        })
        .collect();
    pairs.push(("wts".into(), wts.to_string()));
    pairs.sort();
    let query = pairs
        .iter()
        .map(|(k, v)| {
            // B 站签名规则：值里 !'()* 转十六进制
            let v: String = v
                .chars()
                .map(|c| {
                    if "!\'()*".contains(c) {
                        format!("%{:02X}", c as u32)
                    } else {
                        c.to_string()
                    }
                })
                .collect();
            format!("{k}={v}")
        })
        .collect::<Vec<_>>()
        .join("&");
    let w_rid = md5_hex(&format!("{query}{key}"));
    Ok(format!("{query}&w_rid={w_rid}"))
}

/// 带 Cookie 请求 B 站 API 并解析 JSON（登录态接口用）
pub(super) fn api_json_auth(url: &str, cookies: Option<&BiliCookies>) -> Result<Value, String> {
    api_json_auth_ref(url, cookies, REFERER)
}

/// 同上，可指定 Referer；对 412/352 风控退避重试（空间接口按来源页校验）
pub(super) fn api_json_auth_ref(
    url: &str,
    cookies: Option<&BiliCookies>,
    referer: &str,
) -> Result<Value, String> {
    let mut last_err = String::new();
    // 空间接口风控较凶：4 次尝试、递增退避（含尾部 3.5s）
    for attempt in 0..4u32 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(1000 * attempt as u64));
        }
        let mut req = agent().get(url);
        if let Some(c) = cookies {
            if !c.is_empty() {
                req = req.set("Cookie", &c.header());
            }
        }
        req = req.set("User-Agent", UA_WEB).set("Referer", referer);
        let resp = match req.call() {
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
        return Ok(v);
    }
    Err(crate::i18n::pick(
        format!("请求 B 站接口失败（{last_err}），请稍后重试"),
        format!("Bilibili API request failed ({last_err}); please try again later"),
    ))
}

/// B 站通用 WBI 签名（值按 RFC3986 编码并剔除 !'()* 字符，支持中文关键词搜索）
pub(super) fn wbi_sign_kv(mut pairs: Vec<(String, String)>) -> Result<String, String> {
    use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
    const WBI_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'~');

    let key = wbi_mixin_key()?;
    let wts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    pairs.push(("wts".into(), wts.to_string()));
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    let query = pairs
        .iter()
        .map(|(k, v)| {
            let cleaned: String = v.chars().filter(|c| !"!\'()*".contains(*c)).collect();
            let encoded = utf8_percent_encode(&cleaned, WBI_ENCODE_SET).to_string();
            format!("{k}={encoded}")
        })
        .collect::<Vec<_>>()
        .join("&");
    let w_rid = md5_hex(&format!("{query}{key}"));
    Ok(format!("{query}&w_rid={w_rid}"))
}
