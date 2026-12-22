//! 自定义皮肤图片 asset 放行、拷贝缩放与清理命令。

use std::hash::{Hash, Hasher};

use tauri::{AppHandle, Manager, State};

use crate::AppState;

/// 运行时放行 asset 协议路径：仅允许真实存在的常规图片文件，防止放行任意敏感文件。
#[tauri::command]
pub async fn asset_scope_allow(app: AppHandle, path: String) -> Result<(), String> {
    let p = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if !p.is_file() {
        return Err(crate::i18n::pick("文件不存在", "File does not exist").into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
    ) {
        return Err(crate::i18n::pick("仅允许放行图片文件", "Only image files are allowed").into());
    }
    image::ImageReader::open(&p)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .into_dimensions()
        .map_err(|e| e.to_string())?;
    app.asset_protocol_scope()
        .allow_file(p)
        .map_err(|e| e.to_string())
}

/// 自定义皮肤图的展示用副本：持久化拷贝至 `$APPDATA/skins/`，超大静态图同步缩放到 1920px 以内。
#[tauri::command]
pub async fn prepare_skin_image(
    state: State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    let app_data = state.app_data.clone();
    super::blocking(move || prepare_skin_image_task(app_data, path)).await
}

/// 删除用户从自定义壁纸列表移除的 `$APPDATA/skins/` 副本，防止孤儿文件无限累积。
#[tauri::command]
pub async fn remove_skin_image(
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let skins_dir = state.app_data.join("skins");
    let target = std::path::PathBuf::from(&path);
    super::blocking(move || {
        if let (Ok(canon_dir), Ok(canon_target)) =
            (std::fs::canonicalize(&skins_dir), std::fs::canonicalize(&target))
        {
            if canon_target.starts_with(&canon_dir) && canon_target.is_file() {
                let _ = std::fs::remove_file(&canon_target);
            }
        }
        Ok(())
    })
    .await
}

fn prepare_skin_image_task(app_data: std::path::PathBuf, path: String) -> Result<String, String> {
    let src = std::path::Path::new(&path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
    ) {
        return Err(crate::i18n::pick("不支持的图片格式", "Unsupported image format").into());
    }
    let (mtime, size) = {
        let md = std::fs::metadata(src).map_err(|e| e.to_string())?;
        (
            md.modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0),
            md.len(),
        )
    };
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    mtime.hash(&mut h);
    size.hash(&mut h);
    let stem = format!("{:016x}", h.finish());

    let dir = app_data.join("skins");
    let _ = std::fs::create_dir_all(&dir);

    let reader = image::ImageReader::open(src)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let ext = match reader.format() {
        Some(image::ImageFormat::Jpeg) => "jpg",
        Some(image::ImageFormat::Png) => "png",
        Some(image::ImageFormat::WebP) => "webp",
        Some(image::ImageFormat::Bmp) => "bmp",
        Some(image::ImageFormat::Gif) => "gif",
        _ => return Err(crate::i18n::pick("不支持的图片格式", "Unsupported image format").into()),
    };
    let (w, h) = reader.into_dimensions().map_err(|e| e.to_string())?;
    if ext == "gif" {
        let dest = dir.join(format!("{stem}.gif"));
        if !dest.exists() {
            std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
        }
        return Ok(dest.to_string_lossy().into_owned());
    }

    for candidate_ext in ["png", "jpg", ext] {
        let hit = dir.join(format!("{stem}.{candidate_ext}"));
        if hit.exists() {
            return Ok(hit.to_string_lossy().into_owned());
        }
    }

    if w <= 1920 && h <= 1920 {
        let dest = dir.join(format!("{stem}.{ext}"));
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
        return Ok(dest.to_string_lossy().into_owned());
    }

    let img = image::ImageReader::open(src)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .decode()
        .map_err(|e| e.to_string())?;
    let small = img.thumbnail(1920, 1920);
    let hit = dir.join(format!("{stem}.png"));
    let hit_jpg = dir.join(format!("{stem}.jpg"));
    let dest = if small.color().has_alpha() {
        hit
    } else {
        hit_jpg
    };
    small
        .save_with_format(
            &dest,
            if dest.extension().and_then(|e| e.to_str()) == Some("png") {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::Jpeg
            },
        )
        .map_err(|e| e.to_string())?;
    drop(small);
    drop(img);
    crate::webview_suspend::trim_app_memory();
    Ok(dest.to_string_lossy().into_owned())
}
