//! 在线音质档位归一、等级映射与回退提示辅助（供各音源播放命令与下载命令共享）。

use tauri::{AppHandle, Emitter};

use crate::db;

/// 音质标签（在线曲目播放栏徽标）：FLAC → 无损；≥320kbps → HQ；其余 → 标准。
pub(crate) fn quality_tag(ext: &str, br_kbps: i64) -> String {
    if ext.eq_ignore_ascii_case("flac") {
        "无损".to_string()
    } else if br_kbps >= 320 {
        "HQ".to_string()
    } else {
        "标准".to_string()
    }
}

/// 网易云 weapi level 档位序（越大越高）；未知档位返回 0。
pub(crate) fn netease_level_rank(level: &str) -> i32 {
    match level {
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

/// 网易云服务端上报 level → 用户可读档位名（与官方 App 一致）。
pub(crate) fn netease_level_label(level: &str) -> Option<&'static str> {
    match level {
        "jymaster" => Some("超清母带"),
        "sky" => Some("沉浸环绕声"),
        "jyeffect" => Some("高清环绕声"),
        "hires" => Some("Hi-Res"),
        "lossless" => Some("无损"),
        "exhigh" | "high" => Some("极高"),
        "higher" => Some("较高"),
        "standard" => Some("标准"),
        _ => None,
    }
}

/// 三源分别读取播放音质（`quality_{kind}`），未单独设置过回落旧单一设置。
pub(crate) fn source_quality(conn: &rusqlite::Connection, kind: &str) -> String {
    let q = db::get_setting(conn, &format!("quality_{kind}"))
        .or_else(|| db::get_setting(conn, "quality"))
        .unwrap_or_else(|| "high".to_string());
    match (kind, q.as_str()) {
        ("kugou", "master") => "viper_tape".to_string(),
        _ => q,
    }
}

pub(crate) fn resolve_quality(_kind: &str, quality: &str) -> String {
    quality.to_string()
}

pub(crate) fn quality_key_rank(quality: &str) -> i32 {
    match quality {
        "jymaster" | "master" | "viper_tape" => 80,
        "sky" | "atmos" | "viper_atmos" => 75,
        "jyeffect" | "atmos_2" | "viper_clear" => 70,
        "hires" => 50,
        "lossless" => 40,
        "high" | "exhigh" => 30,
        "higher" => 20,
        "standard" => 10,
        _ => 0,
    }
}

pub(crate) fn quality_label_rank(label: &str) -> i32 {
    match label {
        "超清母带" | "臻品母带" | "蝰蛇母带" | "超品母带" => 80,
        "沉浸环绕声" | "臻品全景声" | "蝰蛇全景声" => 75,
        "高清环绕声" | "臻品音质 2.0" | "臻品音质2.0" | "蝰蛇超清" => 70,
        "Hi-Res" => 50,
        "无损" => 40,
        "HQ" | "极高" => 30,
        "较高" => 20,
        "标准" => 10,
        _ => 0,
    }
}

fn quality_display_label(label: &str) -> &str {
    if !crate::i18n::is_en() {
        return label;
    }
    match label {
        "超清母带" | "臻品母带" | "蝰蛇母带" | "超品母带" => "Master",
        "沉浸环绕声" | "臻品全景声" | "蝰蛇全景声" => "Dolby / Spatial",
        "高清环绕声" => "HD Surround",
        "臻品音质 2.0" | "臻品音质2.0" => "Premium 2.0",
        "蝰蛇超清" => "Viper HD",
        "Hi-Res" => "Hi-Res",
        "无损" => "Lossless",
        "HQ" => "HQ",
        "极高" => "Very High",
        "较高" => "Higher",
        "标准" => "Standard",
        other => other,
    }
}

fn source_display_label(source: &str) -> &str {
    if !crate::i18n::is_en() {
        return source;
    }
    match source {
        "网易云" | "网易云音乐" => "NetEase Cloud",
        "QQ 音乐" | "QQ音乐" => "QQ Music",
        "酷狗" | "酷狗音乐" => "KuGou",
        other => other,
    }
}

/// 音质回退提示：设置的档位未被账号权益或曲目音源满足、实际下发更低档时告知用户。
pub(crate) fn notify_quality_fallback(
    app: &AppHandle,
    source: &str,
    quality: &str,
    actual_label: &str,
    reason: &str,
) {
    let wanted_rank = quality_key_rank(quality);
    let actual_rank = quality_label_rank(actual_label);
    if quality == "viper_tape" && actual_label == "蝰蛇超清" {
        return;
    }
    if wanted_rank <= 10 || actual_rank == 0 || actual_rank >= wanted_rank {
        return;
    }
    let source_disp = source_display_label(source);
    let label_disp = quality_display_label(actual_label);
    let _ = app.emit(
        "player://quality-fallback",
        serde_json::json!({
            "message": crate::i18n::pick(
                format!("{source_disp}：当前以「{label_disp}」音质播放（{reason}）"),
                format!("{source_disp}: playing in \"{label_disp}\" quality ({reason})"),
            )
        }),
    );
}
