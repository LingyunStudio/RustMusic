//! 下载保存路径校验、文件名/子目录清洗、防路径穿越与音频魔数嗅探。

use std::io::Read;
use tauri::State;

use crate::db;
use crate::AppState;

pub(super) fn save_dir(state: &State<AppState>) -> std::path::PathBuf {
    let conn = state.db.lock();
    let custom = db::get_setting(&conn, "save_dir").unwrap_or_default();
    if custom.is_empty() {
        state.app_data.join("下载音乐")
    } else {
        std::path::PathBuf::from(custom)
    }
}

pub(super) fn sanitize_filename(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .trim_matches(|c: char| c.is_whitespace() || c == '.')
        .to_string()
}

fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.trim().to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or(&upper).trim_end();
    matches!(
        stem,
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// 歌单名清洗为合法的单级子目录名（去非法字符、折叠连续空白、限长、规避 Windows 保留设备名）
pub(super) fn sanitize_dir_name(raw: &str) -> String {
    let cleaned = sanitize_filename(raw);
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name: String = collapsed.chars().take(80).collect();
    name = name
        .trim_matches(|c: char| c.is_whitespace() || c == '.')
        .to_string();
    if name.is_empty() {
        name = crate::i18n::pick("未命名歌单", "Untitled Playlist").to_string();
    }
    if is_windows_reserved_name(&name) {
        // 必须在首个 '.' 之前的主干末尾加下划线（否则 "CON.mix" 末尾加 '_' 后主干仍是 "CON"）
        if let Some(dot) = name.find('.') {
            let stem = name[..dot].trim_end();
            let rest = &name[dot..];
            name = format!("{stem}_{rest}");
        } else {
            name.push('_');
        }
    }
    name
}

/// 校验前端传入的 `sub_dir` 仅为安全单级相对目录名，严防路径穿越
pub(super) fn validate_sub_dir(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed.ends_with('.')
        || trimmed.contains(['<', '>', '"', '|', '?', '*'])
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.chars().any(|c| c.is_control())
        || is_windows_reserved_name(trimmed)
    {
        return Err(crate::i18n::pick("无效的下载子目录名称", "Invalid download subfolder name").into());
    }
    Ok(trimmed.to_string())
}

/// 在下载根目录下为歌单原子分配不重名的子目录：
/// 若 `歌单名` 已存在（Windows 大小写不敏感），依次顺延为 `歌单名 (2)`、`歌单名 (3)`…
pub(super) fn allocate_unique_subdir(
    base: &std::path::Path,
    playlist_name: &str,
) -> Result<(String, std::path::PathBuf), String> {
    std::fs::create_dir_all(base).map_err(|e| {
        crate::i18n::pick(
            format!("创建下载目录失败: {e}"),
            format!("Failed to create download folder: {e}"),
        )
    })?;
    let stem = sanitize_dir_name(playlist_name);

    // 预扫描现有同级目录名，辅助大小写不敏感判重；真正落盘用 create_dir 原子排重
    let existing: std::collections::HashSet<String> = std::fs::read_dir(base)
        .ok()
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .map(|s| {
                    if cfg!(windows) {
                        s.to_lowercase()
                    } else {
                        s
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    for idx in 1u32..=999 {
        let candidate = if idx == 1 {
            stem.clone()
        } else {
            format!("{stem} ({idx})")
        };
        let key = if cfg!(windows) {
            candidate.to_lowercase()
        } else {
            candidate.clone()
        };
        let target = base.join(&candidate);
        if existing.contains(&key) || target.exists() {
            continue;
        }
        match std::fs::create_dir(&target) {
            Ok(()) => return Ok((candidate, target)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(crate::i18n::pick(
                    format!("创建歌单下载子目录失败: {e}"),
                    format!("Failed to create playlist download subfolder: {e}"),
                ))
            }
        }
    }
    Err(crate::i18n::pick(
        "同名下载子目录数量过多，请先清理下载目录",
        "Too many duplicate download subfolders; please clean up the download folder",
    )
    .into())
}


/// 根据音频文件头魔数嗅探真实容器扩展名（用于 Navidrome /rest/stream 等无后缀直链）
pub(super) fn sniff_audio_ext(path: &std::path::Path) -> &'static str {
    let Ok(mut f) = std::fs::File::open(path) else {
        return "mp3";
    };
    let mut head = [0u8; 12];
    let n = f.read(&mut head).unwrap_or(0);
    if n >= 4 && &head[0..4] == b"fLaC" {
        return "flac";
    }
    if n >= 8 && &head[4..8] == b"ftyp" {
        return "m4a";
    }
    if n >= 4 && &head[0..4] == b"OggS" {
        return "ogg";
    }
    if n >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WAVE" {
        return "wav";
    }
    "mp3"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocate_unique_subdir_handles_duplicates_and_illegal_chars() {
        let root = std::env::temp_dir().join(format!("rustmusic-dl-subdir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let (d1, p1) = allocate_unique_subdir(&root, "周杰伦/精选:*?").unwrap();
        assert_eq!(d1, "周杰伦 精选");
        assert!(p1.is_dir());

        let (d2, p2) = allocate_unique_subdir(&root, "周杰伦/精选").unwrap();
        assert_eq!(d2, "周杰伦 精选 (2)");
        assert!(p2.is_dir());

        let (d3, p3) = allocate_unique_subdir(&root, "周杰伦 精选").unwrap();
        assert_eq!(d3, "周杰伦 精选 (3)");
        assert!(p3.is_dir());

        // Windows 保留设备名规避（含带扩展名/主干尾部空格的变体）
        let (d4, _) = allocate_unique_subdir(&root, "CON").unwrap();
        assert_eq!(d4, "CON_");
        assert!(validate_sub_dir(&d4).is_ok());
        let (d5, _) = allocate_unique_subdir(&root, "CON.mix").unwrap();
        assert_eq!(d5, "CON_.mix");
        assert!(validate_sub_dir(&d5).is_ok());
        let (d6, _) = allocate_unique_subdir(&root, "CON .txt").unwrap();
        assert_eq!(d6, "CON_.txt");
        assert!(validate_sub_dir(&d6).is_ok());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_sub_dir_blocks_traversal() {
        assert!(validate_sub_dir("周杰伦精选 (2)").is_ok());
        assert!(validate_sub_dir("..").is_err());
        assert!(validate_sub_dir("../evil").is_err());
        assert!(validate_sub_dir("a/b").is_err());
        assert!(validate_sub_dir("a\\b").is_err());
        assert!(validate_sub_dir("C:foo").is_err());
        assert!(validate_sub_dir("NUL").is_err());
        assert!(validate_sub_dir("...").is_err());
        assert!(validate_sub_dir("CON .txt").is_err());
    }
}
