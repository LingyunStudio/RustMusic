//! 网易云歌曲播放直链获取与音质逐级回退。

use super::crypto::weapi_post;

/// 按音质请求播放直链（weapi v1），按 level 取流并逐级回退。
/// 未登录也可播免费曲目（匿名 weapi 取 standard，官方 Web 同款行为，
/// 与酷狗/QQ 的“匿名播免费”保持一致）；高音质档位需登录权益
pub fn song_url(
    id: i64,
    music_u: Option<&str>,
    quality: &str,
) -> Result<Option<(String, i64, String, String)>, String> {
    let music_u = music_u.filter(|s| !s.is_empty());
    // v1 接口按 level 取流：无损权益真实下发 flac（旧接口的 br 阶梯拿不到
    // 无损档），权益不足时服务端降级并在响应 level 字段如实上报；
    // 仍逐级回退到 standard 兜底。hires 档（黑胶 SVIP Hi-Res）也纳入阶梯
    // 设置档位 = 上限：无损档不含 hires level（此前两档共用 hires 优先
    // 链，权益够时选“无损”也会下发 Hi-Res，档位失去意义）
    // 官方 App 档位：标准128k / 较高192k / 极高320k(exhigh) / 无损(lossless) /
    // Hi-Res(hires) / 高清环绕声(jyeffect，黑胶VIP/SVIP) /
    // 沉浸环绕声(sky，黑胶SVIP) / 超清母带(jymaster，黑胶SVIP)。
    // 设置档位 = 上限，权益不足或歌曲无对应音源时沿阶梯向下回落。
    fn level_rank(l: &str) -> i32 {
        match l {
            "jymaster" => 80,
            "sky" => 70,
            "jyeffect" => 60,
            "hires" => 50,
            "lossless" => 40,
            "exhigh" | "high" => 30,
            "higher" => 20,
            "standard" => 10,
            _ => 0,
        }
    }
    let levels: Vec<(&str, i64)> = match quality {
        "jymaster" => vec![
            ("jymaster", 1999_000),
            ("hires", 1999_000),
            ("lossless", 999_000),
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
        "sky" => vec![
            ("sky", 1999_000),
            ("jyeffect", 1999_000),
            ("hires", 1999_000),
            ("lossless", 999_000),
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
        "jyeffect" => vec![
            ("jyeffect", 1999_000),
            ("hires", 1999_000),
            ("lossless", 999_000),
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
        "hires" => vec![
            ("hires", 1999_000),
            ("lossless", 999_000),
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
        "lossless" => vec![
            ("lossless", 999_000),
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
        "higher" => vec![("higher", 192_000), ("standard", 128_000)],
        "standard" => vec![("standard", 128_000)],
        // high / exhigh = 极高 320k
        _ => vec![
            ("exhigh", 320_000),
            ("higher", 192_000),
            ("standard", 128_000),
        ],
    };
    // 匿名只请求 standard：更高档位没有权益必然降级，白耗一次往返
    let levels: Vec<(&str, i64)> = if music_u.is_none() {
        vec![("standard", 128_000)]
    } else {
        levels
    };
    let mut last_hint = crate::i18n::pick(
        "该歌曲没有可播放的音频",
        "No playable audio stream for this track",
    )
    .to_string();
    let mut best_fallback: Option<(String, i64, String, String)> = None;
    for (idx, &(level, default_br)) in levels.iter().enumerate() {
        // 如果之前服务端自动降级已经拿到了比当前候选档位更高或相等的流，直接返回
        if let Some(ref best) = best_fallback {
            if level_rank(&best.3) >= level_rank(level) {
                return Ok(best_fallback);
            }
        }
        let payload = serde_json::json!({
            "ids": format!("[{id}]"), "level": level, "encodeType": "flac", "csrf_token": ""
        })
        .to_string();
        let resp = weapi_post("/weapi/song/enhance/player/url/v1", &payload, music_u)?;
        let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
        if code == 301 || code == 302 {
            // cookie 失效：换音质也无法挽回，整链中止并让前端引导重新登录
            return Err(crate::i18n::pick(
                "网易云登录已过期，请重新登录",
                "NetEase Cloud session expired, please sign in again",
            )
            .into());
        }
        if code != 200 {
            // 其它非 200（如个别档位被权益/风控拒绝）：沿阶梯继续回落，
            // 不能整链中止——否则选高档时表现为"直接无法获取"
            continue;
        }
        let Some(first) = resp.pointer("/data/0").cloned() else {
            // 高档位返回空 data 时沿降级阶梯继续尝试，不中止整条链路
            continue;
        };
        let item_code = first.get("code").and_then(|c| c.as_i64()).unwrap_or(200);
        let url = first
            .get("url")
            .and_then(|u| u.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        if let Some(u) = url {
            let ext = u
                .split('?')
                .next()
                .unwrap_or("")
                .rsplit('/')
                .next()
                .and_then(|seg| seg.rsplit_once('.').map(|(_, e)| e))
                .filter(|e| !e.is_empty() && e.len() <= 5 && e.bytes().all(|b| b.is_ascii_alphanumeric()))
                .unwrap_or("mp3")
                .to_ascii_lowercase();
            // 接口返回的 br 单位是 bps（320000 = 320kbps），统一换算成 kbps 供音质显示
            let real_br = first
                .get("br")
                .and_then(|b| b.as_i64())
                .unwrap_or(default_br)
                / 1000;
            // 服务端权益不足或无对应音效时降级并在 level 字段如实上报实际交付档位
            let delivered_level = first
                .get("level")
                .and_then(|l| l.as_str())
                .unwrap_or("")
                .to_string();
            let candidate = (u, real_br, ext, delivered_level.clone());
            // 命中目标档位，或老接口无 level 字段：直接返回
            if delivered_level.is_empty() || delivered_level == level {
                return Ok(Some(candidate));
            }
            // 实测坑点：请求 jyeffect（高清环绕声）但曲目无环绕声时，网易云服务端会
            // 直接跳级降到 exhigh(320k MP3)，跳过该曲目本身具备的 hires/lossless FLAC！
            // 因此保存当前最优选，若后续阶梯中存在高于 delivered_level 的档位（如 hires），
            // 继续尝试一次以拿回无损/Hi-Res。
            let cand_rank = level_rank(&delivered_level);
            if best_fallback
                .as_ref()
                .map_or(true, |b| cand_rank > level_rank(&b.3))
            {
                best_fallback = Some(candidate);
            }
            let has_better_next = levels[idx + 1..]
                .iter()
                .any(|(nl, _)| level_rank(nl) > cand_rank);
            if !has_better_next {
                return Ok(best_fallback);
            }
            continue;
        }
        last_hint = match item_code {
            404 => crate::i18n::pick(
                "该歌曲暂无版权音频（可能需要 VIP 或已下架）",
                "Track unavailable due to copyright restrictions (may require VIP or be removed)",
            )
            .into(),
            402 => crate::i18n::pick(
                "该内容需要付费",
                "This track requires purchase or subscription",
            )
            .into(),
            600 => crate::i18n::pick(
                "该歌曲需要 VIP 权益",
                "VIP membership required for this track",
            )
            .into(),
            _ => last_hint,
        };
    }
    if best_fallback.is_some() {
        return Ok(best_fallback);
    }
    Err(last_hint)
}
