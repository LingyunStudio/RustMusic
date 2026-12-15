//! 音频文件标签解析、ReplayGain 探测与内嵌/外置封面发现。

use std::path::Path;

use lofty::config::{ParseOptions, ParsingMode};
use lofty::prelude::*;

use crate::db::NewTrack;

use super::covers::save_cover;
use super::norm_path;
use super::scanner::file_stat;

/// 快速读取音频文件标签中的 ReplayGain / EBU R128 响度增益（dB，无标签返回 0.0）。
/// 禁用音频流属性扫描（read_properties=false），仅读文件头标签，开销 < 0.1ms。
pub fn probe_replay_gain(path: &Path) -> f32 {
    if !path.is_file() {
        return 0.0;
    }
    let Ok(probed) = lofty::probe::Probe::open(path).and_then(|p| {
        p.options(
            ParseOptions::new()
                .read_properties(false)
                .parsing_mode(ParsingMode::Relaxed),
        )
        .read()
    }) else {
        return 0.0;
    };
    let parse_db_str = |raw: &str| -> Option<f32> {
        let cleaned = raw
            .trim()
            .trim_end_matches(|c: char| c.is_ascii_alphabetic() || c.is_whitespace());
        cleaned.parse::<f32>().ok().filter(|v| v.is_finite())
    };
    for tag in probed.tags() {
        if let Some(s) = tag.get_string(&lofty::tag::ItemKey::ReplayGainTrackGain) {
            if let Some(db) = parse_db_str(s) {
                return db.clamp(-18.0, 12.0);
            }
        }
        // Opus / R128_TRACK_GAIN（Q7.8 定点整数，参考电平 -23 LUFS，对齐 ReplayGain -18 LUFS 需 +5 dB）
        for item in tag.items() {
            if let lofty::tag::ItemKey::Unknown(k) = item.key() {
                if k.eq_ignore_ascii_case("R128_TRACK_GAIN") {
                    if let Some(s) = item.value().text() {
                        if let Ok(q78) = s.trim().parse::<i32>() {
                            return ((q78 as f32 / 256.0) + 5.0).clamp(-18.0, 12.0);
                        }
                    }
                }
            }
        }
    }
    0.0
}

pub fn parse_track(path: &Path, app_data: &Path) -> Option<NewTrack> {
    let np = norm_path(path);
    let (mtime, size) = file_stat(path);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let format = match ext.as_str() {
        "mp3" => "MP3",
        "flac" => "FLAC",
        "wav" => "WAV",
        "ogg" | "oga" => "OGG",
        "m4a" | "mp4" | "m4b" => "M4A",
        "aac" => "AAC",
        _ => "AUDIO",
    }
    .to_string();

    let (mut title, mut artist, mut album, mut album_artist) =
        (String::new(), String::new(), String::new(), String::new());
    let (mut track_no, mut disc, mut year) = (0i64, 0i64, 0i64);
    let (mut duration, mut bitrate, mut sample_rate, mut bit_depth) = (0f64, 0i64, 0i64, 0i64);
    let mut cover = String::new();

    let mut lrc_path = String::new();
    let lrc_candidate = path.with_extension("lrc");
    if lrc_candidate.exists() {
        lrc_path = lrc_candidate.to_string_lossy().into_owned();
    }

    // Relaxed：个别文件内嵌标签字段不规范（如年份非 4 位数字），默认模式整体
    // 解析失败导致时长/标签全丢，宽松模式跳过坏字段照常出结果
    let tagged = lofty::probe::Probe::open(path)
        .and_then(|p| {
            p.options(ParseOptions::new().parsing_mode(ParsingMode::Relaxed))
                .read()
        })
        .ok();
    if let Some(tagged) = &tagged {
        let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
        if let Some(tag) = tag {
            title = tag.title().map(|s| s.to_string()).unwrap_or_default();
            artist = tag.artist().map(|s| s.to_string()).unwrap_or_default();
            album = tag.album().map(|s| s.to_string()).unwrap_or_default();
            album_artist = tag
                .get_string(&lofty::tag::ItemKey::AlbumArtist)
                .unwrap_or("")
                .to_string();
            track_no = tag.track().map(|v| v as i64).unwrap_or(0);
            disc = tag.disk().map(|v| v as i64).unwrap_or(0);
            year = tag
                .get_string(&lofty::tag::ItemKey::Year)
                .and_then(|s| s.chars().take(4).collect::<String>().parse().ok())
                .unwrap_or(0);

            let pic = tag
                .pictures()
                .iter()
                .find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront)
                .or_else(|| tag.pictures().first());
            if let Some(pic) = pic {
                cover = save_cover(app_data, pic.data(), pic.mime_type()).unwrap_or_default();
            }
        }
        let props = tagged.properties();
        duration = props.duration().as_secs_f64();
        bitrate = props.audio_bitrate().map(|v| v as i64).unwrap_or(0);
        sample_rate = props.sample_rate().map(|v| v as i64).unwrap_or(0);
        bit_depth = props.bit_depth().map(|v| v as i64).unwrap_or(0);
    }

    // 无标签时回退到文件名解析
    if title.is_empty() {
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_else(|| crate::i18n::pick("未知曲目", "Unknown Track"));
        if let Some((a, t)) = stem.split_once(" - ") {
            if artist.is_empty() {
                artist = a.trim().to_string();
            }
            title = t.trim().to_string();
        } else {
            title = stem.to_string();
        }
    }

    Some(NewTrack {
        path: np,
        title,
        artist,
        album,
        album_artist,
        track_no,
        disc,
        year,
        duration,
        format,
        bitrate,
        sample_rate,
        bit_depth,
        cover,
        lrc_path,
        size,
        mtime,
    })
}
