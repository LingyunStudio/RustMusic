//! 网易云二维码登录。

use serde::Serialize;

use super::crypto::{b64_encode, cookie_header, weapi_body, weapi_post, TIMEOUT, UA};

/// 创建扫码登录二维码，返回 (unikey, qr_png_base64)
pub fn qr_create() -> Result<(String, String), String> {
    let resp = weapi_post("/weapi/login/qrcode/unikey", r#"{"type":"1"}"#, None)?;
    let unikey = resp
        .get("unikey")
        .and_then(|v| v.as_str())
        .or_else(|| resp.pointer("/data/unikey").and_then(|v| v.as_str()))
        .ok_or_else(|| {
            crate::i18n::pick(
                format!("获取登录二维码失败: {}", resp),
                format!("Failed to get login QR code: {}", resp),
            )
        })?
        .to_string();

    let text = format!("https://music.163.com/login?codekey={unikey}");
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M)
        .map_err(|e| {
            crate::i18n::pick(
                format!("生成二维码失败: {e:?}"),
                format!("Failed to generate QR code: {e:?}"),
            )
        })?;
    let img = code
        .render::<image::Luma<u8>>()
        .quiet_zone(true)
        .min_dimensions(240, 240)
        .build();
    let mut png_bytes = Vec::new();
    image::DynamicImage::ImageLuma8(img)
        .write_to(
            &mut std::io::Cursor::new(&mut png_bytes),
            image::ImageFormat::Png,
        )
        .map_err(|e| {
            crate::i18n::pick(
                format!("编码二维码图片失败: {e}"),
                format!("Failed to encode QR image: {e}"),
            )
        })?;
    let b64 = b64_encode(&png_bytes);
    Ok((unikey, format!("data:image/png;base64,{b64}")))
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QrCheckResult {
    /// waiting | scanned | success | expired
    pub status: String,
    pub nickname: Option<String>,
    pub music_u: Option<String>,
    pub user_id: Option<i64>,
}

/// 轮询扫码状态；成功时从 Set-Cookie 提取 MUSIC_U
pub fn qr_check(key: &str) -> Result<QrCheckResult, String> {
    let payload = serde_json::json!({ "key": key, "type": "1" }).to_string();
    let url = "https://music.163.com/weapi/login/qrcode/client/login";
    let body = weapi_body(&payload)?;
    let resp = crate::net::with_retry(|| {
        crate::net::shared_agent()
            .post(url)
            .set("Content-Type", "application/x-www-form-urlencoded")
            .set("User-Agent", UA)
            .set("Cookie", &cookie_header(None))
            .timeout(TIMEOUT)
            .send_string(&body)
    })
    .map_err(|e| {
        crate::i18n::pick(
            format!("登录状态查询失败: {e}"),
            format!("Failed to check login status: {e}"),
        )
    })?;

    let set_cookies: Vec<String> = resp
        .all("Set-Cookie")
        .into_iter()
        .map(|s| s.to_string())
        .collect();
    let text = resp.into_string().map_err(|e| {
        crate::i18n::pick(
            format!("登录响应读取失败: {e}"),
            format!("Failed to read login response: {e}"),
        )
    })?;
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        let head: String = text.chars().take(120).collect();
        crate::i18n::pick(
            format!("登录响应解析失败: {e} | body: {head}"),
            format!("Failed to parse login response: {e} | body: {head}"),
        )
    })?;

    let code = json.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    let status = match code {
        800 => "expired",
        801 => "waiting",
        802 => "scanned",
        803 => "success",
        _ => "waiting",
    };
    if status != "success" {
        return Ok(QrCheckResult {
            status: status.into(),
            nickname: None,
            music_u: None,
            user_id: None,
        });
    }
    let music_u = set_cookies
        .iter()
        .find_map(|c| {
            let seg = c.split(';').next()?;
            seg.trim().strip_prefix("MUSIC_U=").map(|s| s.to_string())
        })
        .filter(|s| !s.is_empty());
    let nickname = json
        .pointer("/profile/nickname")
        .and_then(|n| n.as_str())
        .map(|s| s.to_string());
    let user_id = json.pointer("/profile/userId").and_then(|n| n.as_i64());
    if music_u.is_none() {
        return Err(crate::i18n::pick(
            "登录成功但未取到登录凭证，请重试",
            "Signed in, but no session credential returned; please retry",
        )
        .into());
    }
    Ok(QrCheckResult {
        status: "success".into(),
        nickname,
        music_u,
        user_id,
    })
}
