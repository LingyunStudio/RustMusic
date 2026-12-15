//! 通用文件系统与文本解码辅助：跨模块复用，不隶属曲库扫描或歌词命令。

use std::fs;
use std::path::Path;

/// 规范化路径（去掉 Windows `\\?\` 前缀），统一路径表示。
/// 网络映射盘 canonicalize 后是 `\\?\UNC\server\share\...`，剥 `\\?\` 会剩下
/// 非法的 `UNC\server\share`（扫描打不开、静默 0 首）→ 还原成 `\\server\share`。
pub fn norm_path(p: &Path) -> String {
    let s = fs::canonicalize(p)
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .into_owned();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

/// 读取文本文件：UTF-8（剥 BOM）优先，非法 UTF-8 时按 GB18030 解码
/// （GBK 的超集；Windows 记事本时代的中文 `.lrc` / 外部工具导出的 `.m3u`
/// 大量是 GBK——`read_to_string` 遇到会直接报错，内容静默消失）。
pub fn read_text_file_decoded(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    let bytes = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]) {
        Some(rest) => rest.to_vec(),
        None => bytes,
    };
    if let Ok(text) = String::from_utf8(bytes.clone()) {
        return Some(text);
    }
    let (decoded, _, had_errors) = encoding_rs::GB18030.decode(&bytes);
    if had_errors {
        return None;
    }
    Some(decoded.into_owned())
}
