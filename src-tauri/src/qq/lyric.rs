//! 歌词（LRC/QRC，匿名与登录均可用）。

use super::url::*;
use super::*;

// ---------- 歌词（LRC / QRC + 官方翻译） ----------

/// 歌词 + 官方翻译（标准 LRC；trans 可能为空）
pub struct LyricTrans {
    pub lrc: String,
    pub trans: Option<String>,
}

/// `GetPlayLyricInfo` 返回结果：同时覆盖逐字 QRC 与行级 LRC（均携带官方翻译）
pub struct QqPlayLyric {
    pub lrc: String,
    pub trans: Option<String>,
    pub is_qrc: bool,
}

fn unescape_lrc_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    s.replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn decode_b64_lrc(v: &serde_json::Value) -> Option<String> {
    let b64 = v.as_str().filter(|s| !s.is_empty())?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?;
    let s = String::from_utf8_lossy(&bytes).into_owned();
    let s = unescape_lrc_entities(s.trim_start_matches('\u{feff}').trim());
    (!s.is_empty()).then_some(s)
}

/// 解码 `GetPlayLyricInfo` 的 `trans` 字段：
/// 兼容加密 hex QRC（XML / `[ms,dur]` / 标准 LRC）、base64 标准 LRC 以及明文 LRC。
fn decode_trans_field(v: &serde_json::Value) -> Option<String> {
    let raw = v.as_str().map(str::trim).filter(|s| !s.is_empty())?;
    // 1. 加密 hex QRC 译文载荷
    if raw.len() >= 32 && raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        if let Ok(dec) = crate::qrc::decrypt(raw) {
            let s = crate::qrc::extract_lyric_content(&dec).unwrap_or(dec);
            let s = s.replace("\\n", "\n").trim().to_string();
            if !s.is_empty() {
                if crate::qrc::is_qrc(&s) {
                    let lrc = crate::qrc::timed_lines_to_lrc(&s);
                    if !lrc.is_empty() {
                        return Some(lrc);
                    }
                }
                return Some(s);
            }
        }
    }
    // 2. 标准 base64 LRC
    if let Some(s) = decode_b64_lrc(v) {
        return Some(s);
    }
    // 3. 明文 LRC 兜底
    if raw.contains('[') {
        return Some(unescape_lrc_entities(raw));
    }
    None
}

pub fn lyric(songmid: &str) -> Result<Option<LyricTrans>, String> {
    let url = format!(
        "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid={}&g_tk=5381&format=json",
        form_encode(songmid)
    );
    let text = plain_get(&url, "https://y.qq.com/")?;
    let resp: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "{}: {e}",
            crate::i18n::pick("歌词解析失败", "Failed to parse lyrics")
        )
    })?;
    let lrc = resp.get("lyric").and_then(decode_b64_lrc);
    // 响应里的 trans 字段是官方翻译（同为 base64 LRC；部分曲目该旧接口已不再下发）
    let trans = resp.get("trans").and_then(decode_b64_lrc);
    Ok(lrc.map(|lrc| LyricTrans { lrc, trans }))
}

/// 统一歌词接口：musicu `PlayLyricInfo/GetPlayLyricInfo`（支持登录态及匿名调用）。
/// - `qrc == 1`：解密 hex QRC XML 转为增强 LRC，并同步返回官方翻译；
/// - `qrc == 0`：直接解码本接口返回的 base64 行级 LRC 及官方翻译，不再丢弃译文回落到
///   `fcg_query_lyric_new.fcg`（后者当前普遍返回空 `trans`）。
pub fn play_lyric_info(
    songmid: &str,
    cred: Option<(&str, &str)>,
) -> Result<Option<QqPlayLyric>, String> {
    let (uin, cookie) = match cred {
        Some((musicid, musickey)) if !musicid.is_empty() && !musickey.is_empty() => {
            (musicid, Some(credential_cookie(musicid, musickey)))
        }
        _ => ("0", None),
    };
    let payload = serde_json::json!({
        "comm": {"uin": uin, "format": "json", "ct": 19, "cv": 0},
        "req_1": {
            "module": "music.musichallSong.PlayLyricInfo",
            "method": "GetPlayLyricInfo",
            "param": {
                "songMid": songmid,
                "qrc": 1,            // 1 = 优先请求逐字（QRC），无逐字时服务端返回 qrc=0 + 行级 LRC
                "qrc_tts": 0,
                "romalrc": 0,
                "trans": 1
            }
        }
    });
    let resp = musicu_signed(&payload, cookie.as_deref())?;
    let outer_code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    let code = resp
        .pointer("/req_1/code")
        .and_then(|c| c.as_i64())
        .unwrap_or(0);
    if cookie.is_some() && (is_expired_code(outer_code) || is_expired_code(code)) {
        return Err(session_expired_err());
    }
    if code != 0 {
        return Ok(None);
    }

    let trans = resp.pointer("/req_1/data/trans").and_then(decode_trans_field);
    let is_qrc = resp
        .pointer("/req_1/data/qrc")
        .and_then(|v| v.as_i64())
        .unwrap_or(0)
        == 1;

    if is_qrc {
        if let Some(encoded) = resp
            .pointer("/req_1/data/lyric")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            if let Ok(xml) = crate::qrc::decrypt(encoded) {
                if let Some(content) = crate::qrc::extract_lyric_content(&xml) {
                    // XML 属性里的换行是转义文本：还原为真实行
                    let content = content.replace("\\n", "\n");
                    let enhanced = crate::qrc::to_enhanced_lrc(&content);
                    if !enhanced.is_empty() {
                        return Ok(Some(QqPlayLyric {
                            lrc: enhanced,
                            trans,
                            is_qrc: true,
                        }));
                    }
                }
            }
        }
    }

    // qrc == 0（或 QRC 载荷非加密格式）时直接复用 GetPlayLyricInfo 返回的行级 base64 LRC 与官方翻译
    if let Some(lrc) = resp.pointer("/req_1/data/lyric").and_then(decode_b64_lrc) {
        if lrc.contains('[') {
            return Ok(Some(QqPlayLyric {
                lrc,
                trans,
                is_qrc: false,
            }));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod lyric_tests {
    use super::*;

    #[test]
    fn decode_trans_handles_b64_and_plaintext_and_entities() {
        let lrc = "[00:29.56]She&apos;s the one\n[00:33.31]她就是那个人";
        let b64 = base64::engine::general_purpose::STANDARD.encode(lrc.as_bytes());
        let decoded = decode_trans_field(&serde_json::json!(b64)).expect("b64 trans");
        assert!(decoded.contains("She's the one"));
        assert!(decoded.contains("她就是那个人"));

        let plain = decode_trans_field(&serde_json::json!("[00:01.00]你好")).expect("plain trans");
        assert_eq!(plain, "[00:01.00]你好");
    }

    #[test]
    #[ignore] // 需联网实测真实 QQ QRC/LRC + 译文完整解析
    fn live_verify_billie_jean_and_lrc_trans() {
        for (mid, expect_qrc, min_lines, min_trans) in [
            ("002P5kP80d88Vp", true, 90, 65),  // Billie Jean (含未转义双引号)
            ("001fBjy11wgyra", true, 45, 40),  // 10 Minutes
            ("004CwNiE3KiWJo", false, 50, 45), // Not snow,but U (qrc=0 行级 + 译文)
        ] {
            let ql = play_lyric_info(mid, None)
                .expect("play_lyric_info failed")
                .expect("no lyric returned");
            assert_eq!(ql.is_qrc, expect_qrc, "{mid} is_qrc mismatch");
            let mut p = crate::lyrics::parse(&ql.lrc);
            assert!(p.synced, "{mid} not synced");
            if let Some(tr) = &ql.trans {
                crate::lyrics::attach_translations(&mut p, tr);
            }
            let n_trans = p.lines.iter().filter(|l| l.trans.is_some()).count();
            println!(
                "{mid}: is_qrc={} lines={} trans={} sample={:?}",
                ql.is_qrc,
                p.lines.len(),
                n_trans,
                p.lines.get(5).map(|l| (&l.text, &l.trans))
            );
            assert!(
                p.lines.len() >= min_lines,
                "{mid} truncated! lines={}",
                p.lines.len()
            );
            assert!(
                n_trans >= min_trans,
                "{mid} missing trans! n_trans={n_trans}"
            );
        }
    }
}
