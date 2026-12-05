//! 听歌识曲模块：系统播放音频 / 麦克风监听 + 纯 Rust 音频指纹识别 + 三大音源并行匹配。

pub mod capture;
pub mod shazam;

use serde::Serialize;

use crate::kugou::KgSong;
use crate::netease::NetSong;
use crate::qq::QqSong;

pub use capture::{capture_stream, CaptureMode};
pub use shazam::{recognize_pcm_16k, RecognizedMeta};

/// 识曲最终结果：识别出的原曲元数据 + 三大音源各自严格独立的可播匹配结果
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecognizeResult {
    pub recognized: RecognizedMeta,
    pub netease: Vec<NetSong>,
    pub qq: Vec<QqSong>,
    pub kugou: Vec<KgSong>,
    pub captured_ms: u64,
}

fn norm_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_paren = 0usize;
    for ch in s.chars() {
        match ch {
            '(' | '（' | '[' | '【' => in_paren += 1,
            ')' | '）' | ']' | '】' => in_paren = in_paren.saturating_sub(1),
            _ if in_paren > 0 => {}
            _ if ch.is_alphanumeric() || ('\u{4E00}'..='\u{9FFF}').contains(&ch) => {
                for lc in ch.to_lowercase() {
                    out.push(lc);
                }
            }
            _ => {}
        }
    }
    out
}

/// 计算候选曲目与识别元数据的匹配度，优先原版而非翻唱/DJ/伴奏
fn match_score(target_title: &str, target_artist: &str, cand_title: &str, cand_artist: &str) -> i32 {
    let tt = norm_text(target_title);
    let ta = norm_text(target_artist);
    let ct = norm_text(cand_title);
    let ca = norm_text(cand_artist);
    let mut score = 0i32;

    if !tt.is_empty() && !ct.is_empty() {
        if ct == tt {
            score += 100;
        } else if ct.contains(&tt) || tt.contains(&ct) {
            score += 60;
        }
    }
    if !ta.is_empty() && !ca.is_empty() {
        if ca == ta {
            score += 80;
        } else if ca.contains(&ta) || ta.contains(&ca) {
            score += 50;
        } else {
            // 英文/多歌手拆分命中
            for tok in target_artist
                .split(['/', ',', '&', '、', '·', ' '])
                .map(norm_text)
                .filter(|t| t.len() >= 2)
            {
                if ca.contains(&tok) {
                    score += 25;
                    break;
                }
            }
        }
    }

    // 轻度降权伴奏/DJ/翻唱，除非识别结果本身包含该词
    let lower_cand = cand_title.to_lowercase();
    let lower_target = target_title.to_lowercase();
    for noisy in ["dj", "伴奏", "翻唱", "cover", "karaoke", "纯音乐", "remix"] {
        if lower_cand.contains(noisy) && !lower_target.contains(noisy) {
            score -= 35;
        }
    }
    score
}

/// 并行在用户勾选的音源（网易云 / QQ 音乐 / 酷狗）中检索匹配曲目，每源返回最多 4 条最相关结果
pub fn match_sources(
    meta: &RecognizedMeta,
    sources: &[String],
    netease_cookie: Option<&str>,
) -> (Vec<NetSong>, Vec<QqSong>, Vec<KgSong>) {
    let want_netease = sources.is_empty() || sources.iter().any(|s| s == "netease");
    let want_qq = sources.is_empty() || sources.iter().any(|s| s == "qq");
    let want_kugou = sources.is_empty() || sources.iter().any(|s| s == "kugou");

    // 构造干净检索词：主标题 + 歌手（去掉英文副标括注，提升三大国内平台命中率）
    let clean_title = meta
        .title
        .split(['(', '（'])
        .next()
        .unwrap_or(&meta.title)
        .trim();
    let primary_artist = meta
        .artist
        .split(['&', ',', '、', '/'])
        .next()
        .unwrap_or(&meta.artist)
        .trim();
    let query = if primary_artist.is_empty() {
        clean_title.to_string()
    } else {
        format!("{clean_title} {primary_artist}")
    };

    let title = &meta.title;
    let artist = &meta.artist;

    std::thread::scope(|s| {
        let h_net = want_netease.then(|| {
            let q = query.clone();
            s.spawn(move || -> Vec<NetSong> {
                let Ok(mut res) = crate::netease::search(&q, 10, 0, netease_cookie) else {
                    return vec![];
                };
                res.songs.sort_by_key(|song| {
                    -match_score(title, artist, &song.name, &song.artist_str())
                });
                res.songs.truncate(4);
                res.songs
            })
        });

        let h_qq = want_qq.then(|| {
            let q = query.clone();
            s.spawn(move || -> Vec<QqSong> {
                let Ok(mut songs) = crate::qq::search(&q, 10, 1) else {
                    return vec![];
                };
                songs.sort_by_key(|song| -match_score(title, artist, &song.name, &song.singer));
                songs.truncate(4);
                songs
            })
        });

        let h_kg = want_kugou.then(|| {
            let q = query.clone();
            s.spawn(move || -> Vec<KgSong> {
                let Ok(mut songs) = crate::kugou::search(&q, 1) else {
                    return vec![];
                };
                songs.sort_by_key(|song| -match_score(title, artist, &song.name, &song.singer));
                songs.truncate(4);
                songs
            })
        });

        let net = h_net.and_then(|h| h.join().ok()).unwrap_or_default();
        let qq = h_qq.and_then(|h| h.join().ok()).unwrap_or_default();
        let kg = h_kg.and_then(|h| h.join().ok()).unwrap_or_default();
        (net, qq, kg)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recognize::capture::downmix_and_resample_to_16k;

    #[test]
    fn match_score_prefers_original_over_dj_cover() {
        let orig = match_score("七里香", "周杰伦", "七里香", "周杰伦");
        let dj = match_score("七里香", "周杰伦", "七里香 (DJ翻唱版)", "某主播");
        assert!(orig > dj + 80, "orig={orig}, dj={dj}");
    }

    #[test]
    fn resample_preserves_duration() {
        // 48kHz 1 秒正弦波 → 16kHz 约 16000 采样点
        let src: Vec<f32> = (0..48_000)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * (i as f32) / 48_000.0).sin() * 0.5)
            .collect();
        let mut out = Vec::new();
        let mut frac = 0.0;
        downmix_and_resample_to_16k(&src, 48_000, &mut out, &mut frac);
        assert!((out.len() as i64 - 16_000).abs() <= 4, "len={}", out.len());
    }

    /// 实网端到端测试：拉取一段官方正版音频试听流 → 解码 6 秒重采样到 16kHz →
    /// 纯 Rust 指纹识曲 → 验证识别出曲名并匹配网易云/QQ/酷狗三源
    #[test]
    #[ignore]
    fn live_shazam_fingerprint_and_three_source_match() {
        use rodio::Source;
        // 通过 iTunes Search API 获取一首官方正版曲目的 30s 预览音频（避免搜到 DJ 混音）
        let itunes = crate::net::shared_agent()
            .get("https://itunes.apple.com/search?term=Shape+of+You+Ed+Sheeran&entity=song&limit=1")
            .timeout(std::time::Duration::from_secs(10))
            .call()
            .expect("itunes search")
            .into_string()
            .expect("itunes body");
        let iv: serde_json::Value = serde_json::from_str(&itunes).expect("itunes json");
        let url = iv
            .pointer("/results/0/previewUrl")
            .and_then(|v| v.as_str())
            .expect("itunes previewUrl")
            .to_string();
        println!("testing official studio preview: {url}");
        let resp = crate::net::shared_agent()
            .get(&url)
            .timeout(std::time::Duration::from_secs(15))
            .call()
            .expect("download sample audio");
        let mut bytes = Vec::new();
        use std::io::Read;
        resp.into_reader()
            .take(512 * 1024)
            .read_to_end(&mut bytes)
            .expect("read audio bytes");
        let decoder = rodio::Decoder::new(std::io::Cursor::new(bytes)).expect("decode audio");
        let sr = decoder.sample_rate().get();
        let ch = decoder.channels().get().max(1) as usize;
        // 从第 5 秒起取 6 秒，特征更丰富
        let skip_frames = (sr as usize) * 5;
        let take_frames = (sr as usize) * 6;
        let mut mono = Vec::with_capacity(take_frames);
        let mut iter = decoder.into_iter();
        // skip
        for _ in 0..(skip_frames * ch) {
            if iter.next().is_none() {
                break;
            }
        }
        for _ in 0..take_frames {
            let mut acc = 0.0f32;
            let mut got = 0usize;
            for _ in 0..ch {
                if let Some(v) = iter.next() {
                    acc += v;
                    got += 1;
                }
            }
            if got == 0 {
                break;
            }
            mono.push(acc / (got as f32));
        }
        let mut pcm_16k = Vec::new();
        let mut frac = 0.0;
        downmix_and_resample_to_16k(&mono, sr, &mut pcm_16k, &mut frac);
        println!("decoded {} samples @ 16kHz (from {}Hz {}ch)", pcm_16k.len(), sr, ch);

        let recognized = recognize_pcm_16k(&pcm_16k)
            .expect("shazam recognize request failed")
            .expect("shazam did not match test song");
        println!(
            "✓ Shazam recognized: {} - {} (album: {})",
            recognized.title, recognized.artist, recognized.album
        );
        let sources = vec!["netease".into(), "qq".into(), "kugou".into()];
        let (net, qq, kg) = match_sources(&recognized, &sources, None);
        println!(
            "✓ 3-source match counts: netease={}, qq={}, kugou={}",
            net.len(),
            qq.len(),
            kg.len()
        );
        assert!(!net.is_empty() || !qq.is_empty() || !kg.is_empty());
    }
}
