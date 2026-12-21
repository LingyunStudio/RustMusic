//! 网易云行级 LRC 与逐字 YRC 歌词获取。

use super::crypto::weapi_post;

/// 获取歌词（LRC 文本，含逐行时间标签）
/// 歌词文本 + 可选行级翻译（tlyric，标准 LRC）
pub struct LyricText {
    pub lrc: String,
    pub trans: Option<String>,
}

pub fn lyric(id: i64, music_u: Option<&str>) -> Result<Option<LyricText>, String> {
    let music_u = music_u.filter(|s| !s.is_empty());
    let payload = serde_json::json!({
        "id": id.to_string(), "tv": "-1", "lv": "-1",
        "rv": "-1", "kv": "-1", "csrf_token": ""
    })
    .to_string();
    let resp = weapi_post("/weapi/song/lyric", &payload, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(crate::i18n::pick(
            format!("获取歌词失败（code {code}）"),
            format!("Failed to fetch lyrics (code {code})"),
        ));
    }
    let trans = resp
        .pointer("/tlyric/lyric")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| s.contains('['));
    let lrc = resp
        .pointer("/lrc/lyric")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    Ok(lrc.map(|lrc| LyricText { lrc, trans }))
}

/// 获取逐字歌词（yrc），返回转换为增强 LRC 的文本
/// （[mm:ss.xx]<mm:ss.xx>字...，时间精度 10ms 即 yrc 原始精度）。
/// 需要开通逐字歌词权益的歌曲才有；没有时返回 None，调用方回落行级 LRC。
pub fn lyric_yrc(id: i64, music_u: Option<&str>) -> Result<Option<LyricText>, String> {
    let music_u = music_u.filter(|s| !s.is_empty());
    // 逐字歌词必须走 /lyric/v1 端点（旧 /lyric 端点无 yrc/ytlrc 字段），
    // yv=-1 请求逐字、ytv=-1 请求逐字对齐译文（ytlrc）；没有时 yrc 缺失 → 回落行级
    let payload = serde_json::json!({
        "id": id.to_string(), "lv": "-1", "tv": "-1",
        "rv": "-1", "kv": "-1", "yv": "-1", "yrv": "-1", "ytv": "-1",
        "csrf_token": ""
    })
    .to_string();
    let resp = weapi_post("/weapi/song/lyric/v1?tagVer=1", &payload, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Ok(None);
    }
    let yrc = resp
        .pointer("/yrc/lyric")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());
    let Some(yrc) = yrc else { return Ok(None) };
    let trans = extract_yrc_trans(&resp);
    Ok(crate::lyrics::yrc_to_enhanced_lrc(yrc).map(|lrc| LyricText { lrc, trans }))
}

/// 优先选取与逐字 YRC 时间轴精确对齐的 `/ytlrc/lyric`，缺失时回退行级 `/tlyric/lyric`。
fn extract_yrc_trans(resp: &serde_json::Value) -> Option<String> {
    resp.pointer("/ytlrc/lyric")
        .and_then(|v| v.as_str())
        .filter(|s| s.contains('['))
        .or_else(|| {
            resp.pointer("/tlyric/lyric")
                .and_then(|v| v.as_str())
                .filter(|s| s.contains('['))
        })
        .map(|s| s.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_ytlrc_over_tlyric_for_yrc() {
        let resp = serde_json::json!({
            "ytlrc": { "lyric": "[00:14.000]听说" },
            "tlyric": { "lyric": "[00:12.737]旧时间轴" }
        });
        assert_eq!(extract_yrc_trans(&resp).as_deref(), Some("[00:14.000]听说"));

        let fallback = serde_json::json!({
            "ytlrc": { "lyric": "" },
            "tlyric": { "lyric": "[00:12.737]回退译文" }
        });
        assert_eq!(
            extract_yrc_trans(&fallback).as_deref(),
            Some("[00:12.737]回退译文")
        );
    }
}
