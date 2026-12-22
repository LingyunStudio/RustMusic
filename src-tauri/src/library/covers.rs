//! 本地曲库封面 SHA-256 去重存储、缩略图迁移与孤儿封面垃圾回收。

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use sha2::{Digest, Sha256};

use crate::cover::trim_scan_white_border;

fn publish(path: &Path, write: impl FnOnce(&Path) -> bool) -> bool {
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("{}.{id}.tmp", std::process::id()));
    if write(&tmp) && fs::rename(&tmp, path).is_ok() {
        return true;
    }
    let _ = fs::remove_file(tmp);
    path.metadata().is_ok_and(|m| m.len() > 0)
}

fn publish_jpeg(path: &Path, img: &image::DynamicImage) -> bool {
    publish(path, |tmp| {
        img.to_rgb8()
            .save_with_format(tmp, image::ImageFormat::Jpeg)
            .is_ok()
    })
}

/// 按图片二进制内容 SHA-256（前 128-bit）去重落盘封面：
/// - 同一张专辑的多首无损曲目共享同一份原图与 `_s` 缩略图，避免重复解码 3000×3000 大图并让前端 WebView2 共享解码位图缓存；
/// - 确定性 SHA-256 跨 Rust 编译器版本恒定不变（替代不稳定的 `DefaultHasher`）。
pub(super) fn save_cover(
    app_data: &Path,
    data: &[u8],
    mime: Option<&lofty::picture::MimeType>,
) -> Option<String> {
    if data.is_empty() {
        return None;
    }
    let digest = Sha256::digest(data);
    let mut name = String::with_capacity(34);
    name.push_str("c_");
    for b in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut name, "{b:02x}");
    }
    let dir = app_data.join("covers");
    let _ = fs::create_dir_all(&dir);

    let dest_jpg = dir.join(format!("{name}.jpg"));
    let small_jpg = dir.join(format!("{name}_s.jpg"));
    // 快速命中：同专辑前序曲目已解码生成过该封面，零图像解码直接复用路径
    if [&dest_jpg, &small_jpg]
        .iter()
        .all(|p| p.metadata().is_ok_and(|m| m.len() > 0))
    {
        return Some(dest_jpg.to_string_lossy().into_owned());
    }

    // 优先解码、自动去除单侧/双侧扫描白边，并压缩为统一尺寸的 JPEG
    if let Ok(img) = image::load_from_memory(data) {
        let (img, _) = trim_scan_white_border(img);
        let img = if img.width() > 600 || img.height() > 600 {
            img.thumbnail(600, 600)
        } else {
            img
        };
        if publish_jpeg(&dest_jpg, &img) {
            // 列表用小缩略图（160px 解码 ≈ 100KB，600px ≈ 1.4MB）：
            // 长列表滚动时的解码缓存是渲染内存的大头，行高只有 64px 用不到 600px
            publish_jpeg(&small_jpg, &img.thumbnail(160, 160));
            return Some(dest_jpg.to_string_lossy().into_owned());
        }
    }

    // 解码失败则按原始格式保存
    let ext = match mime {
        Some(lofty::picture::MimeType::Png) => "png",
        Some(lofty::picture::MimeType::Jpeg) => "jpg",
        Some(lofty::picture::MimeType::Bmp) => "bmp",
        Some(lofty::picture::MimeType::Gif) => "gif",
        Some(lofty::picture::MimeType::Tiff) => "tiff",
        _ => "img",
    };
    let dest = dir.join(format!("{name}.{ext}"));
    if !dest.exists() {
        publish(&dest, |tmp| fs::write(tmp, data).is_ok()).then_some(())?;
    }
    Some(dest.to_string_lossy().into_owned())
}

/// 回收 `app_data/covers/` 下不再被任何本地曲目（含软删除喜欢记录）引用的孤儿封面文件：
/// - 自动保留被引用封面的 `<stem>_s.<ext>` 列表缩略图；
/// - 跳过 `smtc/` 等子目录以及最近 60 秒内刚写入的文件（防止与并发拖拽单曲导入产生竞态）。
pub fn gc_orphan_covers(app_data: &Path, referenced_paths: &HashSet<String>) {
    let dir = app_data.join("covers");
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut keep_names: HashSet<String> = HashSet::with_capacity(referenced_paths.len() * 2);
    for raw in referenced_paths {
        let p = Path::new(raw);
        if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
            let key = if cfg!(windows) {
                fname.to_lowercase()
            } else {
                fname.to_string()
            };
            keep_names.insert(key);
            if let (Some(stem), Some(ext)) = (
                p.file_stem().and_then(|s| s.to_str()),
                p.extension().and_then(|e| e.to_str()),
            ) {
                let small_name = format!("{stem}_s.{ext}");
                let small_key = if cfg!(windows) {
                    small_name.to_lowercase()
                } else {
                    small_name
                };
                keep_names.insert(small_key);
                // 兼容 .png 原图配 _s.jpg 小图
                let small_jpg = format!("{stem}_s.jpg");
                keep_names.insert(if cfg!(windows) {
                    small_jpg.to_lowercase()
                } else {
                    small_jpg
                });
            }
        }
    }
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let key = if cfg!(windows) {
            fname.to_lowercase()
        } else {
            fname.to_string()
        };
        if keep_names.contains(&key) {
            continue;
        }
        let recently_written = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|mt| now.duration_since(mt).ok())
            .map(|age| age.as_secs() < 60)
            .unwrap_or(false);
        if !recently_written {
            let _ = fs::remove_file(path);
        }
    }
}

/// 为存量 600px 封面补生成 160px 列表缩略图（升级旧库的一次性后台迁移）。
/// 补齐前前端对缺失小图的封面自动回退到原图，功能不受影响
pub fn migrate_cover_thumbs(app_data: &Path) {
    let app_data = app_data.to_path_buf();
    std::thread::spawn(move || {
        let dir = app_data.join("covers");
        let Ok(entries) = fs::read_dir(&dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".jpg") || name.ends_with("_s.jpg") {
                continue;
            }
            let stem = name.strip_suffix(".jpg").unwrap_or(name);
            let small = dir.join(format!("{stem}_s.jpg"));
            if small.exists() {
                continue;
            }
            if let Ok(img) = image::open(&p) {
                publish_jpeg(&small, &img.thumbnail(160, 160));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_hash_deduplicates_identical_covers_and_cleans_orphans() {
        let dir = std::env::temp_dir().join(format!(
            "rustmusic_cover_dedup_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // 构造一张 80x80 的纯色测试 PNG
        let img = image::RgbImage::from_pixel(80, 80, image::Rgb([60, 120, 210]));
        let mut raw_png = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut raw_png), image::ImageFormat::Png)
            .unwrap();

        let p1 = save_cover(&dir, &raw_png, Some(&lofty::picture::MimeType::Png)).unwrap();
        let p2 = save_cover(&dir, &raw_png, Some(&lofty::picture::MimeType::Png)).unwrap();
        assert_eq!(p1, p2, "Identical cover bytes must deduplicate to exact same path");
        assert!(Path::new(&p1).exists());

        // 写入一个超过 60s 的孤儿封面文件，验证 gc_orphan_covers 仅回收孤儿而保留被引用原图与 _s 小图
        let orphan = dir.join("covers").join("legacy_orphan.jpg");
        fs::write(&orphan, b"stale").unwrap();
        let old_time = filetime::FileTime::from_unix_time(1_700_000_000, 0);
        filetime::set_file_mtime(&orphan, old_time).unwrap();
        filetime::set_file_mtime(&p1, old_time).unwrap();

        let mut refs = HashSet::new();
        refs.insert(p1.clone());
        gc_orphan_covers(&dir, &refs);

        assert!(!orphan.exists(), "Orphan cover must be garbage-collected");
        assert!(Path::new(&p1).exists(), "Referenced cover must be preserved");
        let small = Path::new(&p1).with_file_name(format!(
            "{}_s.jpg",
            Path::new(&p1).file_stem().unwrap().to_string_lossy()
        ));
        assert!(small.exists(), "Referenced cover _s.jpg thumbnail must be preserved");

        let _ = fs::remove_dir_all(&dir);
    }
}
