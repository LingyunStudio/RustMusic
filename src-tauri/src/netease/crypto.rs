//! 网易云 WEAPI 加密与 HTTP 传输辅助。

use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
use md5::{Digest, Md5};
use num_bigint::BigUint;
use std::time::Duration;

const WEAPI_PRESET: &[u8; 16] = b"0CoJUm6Qyw8W8jud";
const WEAPI_IV: &[u8; 16] = b"0102030405060708";
const WEAPI_RSA_E_HEX: &str = "010001";
const WEAPI_RSA_N_HEX: &str = "e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
pub(super) const UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
pub(super) const TIMEOUT: Duration = Duration::from_secs(12);

// ---------- 加密 ----------

#[allow(dead_code)]
fn md5_hex(data: &[u8]) -> String {
    let mut h = Md5::new();
    h.update(data);
    hex::encode(h.finalize())
}

#[allow(dead_code)]
fn aes_ecb_encrypt_hex(key: &[u8; 16], data: &[u8]) -> String {
    let cipher = aes::Aes128::new(GenericArray::from_slice(key));
    let mut padded = data.to_vec();
    let pad = 16 - (padded.len() % 16);
    padded.extend(std::iter::repeat(pad as u8).take(pad));
    let mut out = Vec::with_capacity(padded.len());
    for chunk in padded.chunks(16) {
        let mut block = GenericArray::clone_from_slice(chunk);
        cipher.encrypt_block(&mut block);
        out.extend_from_slice(&block);
    }
    hex::encode_upper(out)
}

/// AES-128-CBC + PKCS7（手写链接：c_i = E(p_i XOR c_{i-1})）
fn aes_cbc_encrypt(key: &[u8; 16], data: &[u8], iv: &[u8; 16]) -> Vec<u8> {
    let cipher = aes::Aes128::new(GenericArray::from_slice(key));
    let mut padded = data.to_vec();
    let pad = 16 - (padded.len() % 16);
    padded.extend(std::iter::repeat(pad as u8).take(pad));
    let mut prev = *iv;
    let mut out = Vec::with_capacity(padded.len());
    for chunk in padded.chunks_mut(16) {
        for (b, p) in chunk.iter_mut().zip(prev.iter()) {
            *b ^= p;
        }
        let mut block = GenericArray::clone_from_slice(chunk);
        cipher.encrypt_block(&mut block);
        prev.copy_from_slice(&block);
        out.extend_from_slice(&block);
    }
    out
}

pub(super) fn b64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn rsa_encrypt_hex(input: &[u8]) -> Result<String, String> {
    let mut rev = input.to_vec();
    rev.reverse();
    // 文本按十六进制字节解读为大整数，裸 RSA（无填充，与平台约定一致）
    let m_bytes = hex::decode(&hex::encode(&rev)).map_err(|e| e.to_string())?;
    let e_bytes = hex::decode(WEAPI_RSA_E_HEX)
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("RSA 指数配置错误", "Invalid RSA exponent config")))?;
    let n_bytes = hex::decode(WEAPI_RSA_N_HEX)
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("RSA 模数配置错误", "Invalid RSA modulus config")))?;
    let m = BigUint::from_bytes_be(&m_bytes);
    let e = BigUint::from_bytes_be(&e_bytes);
    let n = BigUint::from_bytes_be(&n_bytes);
    let c = m.modpow(&e, &n);
    let s = hex::encode_upper(c.to_bytes_be());
    Ok(format!("{s:0>256}"))
}

fn random_secret() -> [u8; 16] {
    use rand::Rng;
    const CHARSET: &[u8] = b"poiuytrewqasdfghjklmnbvcxzQWERTYUIOPASDFGHJKLZXCVBNM0123456789";
    let mut rng = rand::thread_rng();
    let mut out = [0u8; 16];
    for b in out.iter_mut() {
        *b = CHARSET[rng.gen_range(0..CHARSET.len())];
    }
    out
}

fn form_encode(s: &str) -> String {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

/// weapi 请求体（AES-CBC 双层 + RSA），返回 "params=...&encSecKey=..."
pub(super) fn weapi_body(payload: &str) -> Result<String, String> {
    let secret = random_secret();
    let first = b64_encode(&aes_cbc_encrypt(WEAPI_PRESET, payload.as_bytes(), WEAPI_IV));
    let second = b64_encode(&aes_cbc_encrypt(&secret, first.as_bytes(), WEAPI_IV));
    let enc_sec = rsa_encrypt_hex(&secret)?;
    Ok(format!(
        "params={}&encSecKey={}",
        form_encode(&second),
        enc_sec
    ))
}

// ---------- HTTP ----------

pub(super) fn cookie_header(music_u: Option<&str>) -> String {
    match music_u {
        Some(u) if !u.is_empty() => format!("os=pc; appver=2.10.13; MUSIC_U={u}"),
        _ => "os=pc; appver=2.10.13".to_string(),
    }
}

pub(super) fn post_form(url: &str, body: &str, music_u: Option<&str>) -> Result<serde_json::Value, String> {
    // 传输级错误（DNS/连接/TLS）自动重试一次（issue#8-2：网络/代理切换自愈）
    let resp = crate::net::with_retry(|| {
        crate::net::shared_agent()
            .post(url)
            .set("Content-Type", "application/x-www-form-urlencoded")
            .set("User-Agent", UA)
            .set("Cookie", &cookie_header(music_u))
            .timeout(TIMEOUT)
            .send_string(body)
    })
    .map_err(|e| format!("{}: {e}", crate::i18n::pick("网易云接口请求失败", "NetEase API request failed")))?;
    let status = resp.status();
    let text = resp
        .into_string()
        .map_err(|e| format!("{}: {e}", crate::i18n::pick("网易云接口响应读取失败", "Failed to read NetEase API response")))?;
    serde_json::from_str(&text).map_err(|e| {
        let head: String = text.chars().take(180).collect();
        if crate::i18n::is_en() {
            format!("Unexpected NetEase API response (HTTP {status}): {e} | body: {head}")
        } else {
            format!("网易云接口响应异常（HTTP {status}）: {e} | body: {head}")
        }
    })
}

pub(super) fn weapi_post(
    path: &str,
    payload: &str,
    music_u: Option<&str>,
) -> Result<serde_json::Value, String> {
    let url = format!("https://music.163.com{path}");
    let body = weapi_body(payload)?;
    post_form(&url, &body, music_u)
}

/// 快速 weapi 请求（联想建议专用：3.5s 短超时、不重试，避免输入时阻塞）
pub(super) fn weapi_post_fast(
    path: &str,
    payload: &str,
    music_u: Option<&str>,
) -> Result<serde_json::Value, String> {
    let url = format!("https://music.163.com{path}");
    let body = weapi_body(payload)?;
    let resp = crate::net::shared_agent()
        .post(&url)
        .set("Content-Type", "application/x-www-form-urlencoded")
        .set("User-Agent", UA)
        .set("Cookie", &cookie_header(music_u))
        .timeout(Duration::from_millis(3500))
        .send_string(&body)
        .map_err(|e| crate::net::sanitize_err(&e))?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}
