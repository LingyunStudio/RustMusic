//! 设置：播放音质 / 关闭行为 / 自动更新 / 缓存管理

use serde_json::json;
use tauri::State;

use crate::db;
use crate::models::SettingsPayload;
use crate::AppState;

use super::engine_clone;
#[tauri::command]
pub async fn set_play_quality(
    state: State<'_, AppState>,
    kind: String,
    quality: String,
) -> Result<(), String> {
    let key = match kind.as_str() {
        "qq" => {
            // QQ 音乐官方 App 完整档位：
            // standard(128k) / high(HQ 320k) / lossless(SQ 无损) / hires(Hi-Res 24bit)
            // atmos_2(臻品音质 2.0 SVIP) / atmos(臻品全景声 SVIP) / master(臻品母带 24bit/192kHz SVIP)
            if !matches!(
                quality.as_str(),
                "standard" | "high" | "lossless" | "hires" | "atmos_2" | "atmos" | "master"
            ) {
                return Err(
                    crate::i18n::pick("无效的音质选项", "Invalid audio quality option").into(),
                );
            }
            "quality_qq".to_string()
        }
        "netease" => {
            // 网易云官方 App 完整档位（weapi level）：
            // standard(128k) / higher(192k) / high(极高 320k) / lossless(无损) / hires(Hi-Res)
            // jyeffect(高清环绕声 VIP) / sky(沉浸环绕声 SVIP) / jymaster(超清母带 SVIP)
            if !matches!(
                quality.as_str(),
                "standard"
                    | "higher"
                    | "high"
                    | "lossless"
                    | "hires"
                    | "jyeffect"
                    | "sky"
                    | "jymaster"
            ) {
                return Err(
                    crate::i18n::pick("无效的音质选项", "Invalid audio quality option").into(),
                );
            }
            "quality_netease".to_string()
        }
        "kugou" => {
            // 酷狗音乐官方 App 完整档位：
            // standard(128k) / high(HQ 320k) / lossless(SQ 无损) / hires(Hi-Res)
            // viper_clear(蝰蛇超清 SVIP) / viper_atmos(蝰蛇全景声 SVIP) / viper_tape(蝰蛇母带 SVIP)
            if !matches!(
                quality.as_str(),
                "standard"
                    | "high"
                    | "lossless"
                    | "hires"
                    | "viper_clear"
                    | "viper_atmos"
                    | "viper_tape"
                    | "master"
            ) {
                return Err(
                    crate::i18n::pick("无效的音质选项", "Invalid audio quality option").into(),
                );
            }
            "quality_kugou".to_string()
        }
        _ => return Err(crate::i18n::pick("无效的音源", "Invalid audio source").into()),
    };
    let conn = state.db.lock();
    db::save_setting(&conn, &key, &quality)?;
    Ok(())
}

/// 关闭主窗口行为：tray = 最小化到托盘（默认）；exit = 直接退出应用
#[tauri::command]
pub async fn set_close_action(state: State<'_, AppState>, action: String) -> Result<(), String> {
    if !matches!(action.as_str(), "tray" | "exit") {
        return Err(crate::i18n::pick("无效的关闭行为", "Invalid close window action").into());
    }
    state
        .close_to_tray
        .store(action != "exit", std::sync::atomic::Ordering::Relaxed);
    let conn = state.db.lock();
    db::save_setting(&conn, "close_action", &action)?;
    Ok(())
}
#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<SettingsPayload, String> {
    let conn = state.db.lock();
    let volume: f32 = db::get_setting(&conn, "volume")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.8);
    let speed: f32 = db::get_setting(&conn, "speed")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    let eq_gains: Vec<f32> = db::get_setting(&conn, "eq_gains")
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| vec![0.0; 10]);
    let eq_enabled = db::get_setting(&conn, "eq_enabled")
        .map(|s| s == "true")
        .unwrap_or(false);
    let eq_preamp: f32 = db::get_setting(&conn, "eq_preamp")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let eq_anti_clip = db::get_setting(&conn, "eq_anti_clip")
        .map(|s| s != "false")
        .unwrap_or(true);
    let replay_gain = db::get_setting(&conn, "replay_gain")
        .map(|s| s == "true")
        .unwrap_or(false);
    let pitch_preserve = db::get_setting(&conn, "pitch_preserve")
        .map(|s| s != "false")
        .unwrap_or(true);
    let quality = db::get_setting(&conn, "quality").unwrap_or_else(|| "high".to_string());
    // 三源分别的音质（issue 跟进：各源权益/档位不同，分开设置）；
    // 未单独设置过时回落到旧的单一 quality，老用户设置无缝迁移
    let quality_netease = super::source_quality(&conn, "netease");
    let quality_qq = super::source_quality(&conn, "qq");
    let quality_kugou = super::source_quality(&conn, "kugou");
    let cache_limit: u64 = db::get_setting(&conn, "cache_limit")
        .and_then(|v| v.parse().ok())
        .unwrap_or(2 * 1024 * 1024 * 1024);
    let close_action = db::get_setting(&conn, "close_action").unwrap_or_else(|| "tray".to_string());
    let auto_update = db::get_setting(&conn, "auto_update")
        .map(|s| s != "false")
        .unwrap_or(true);
    let wasapi_exclusive = db::get_setting(&conn, "wasapi_exclusive")
        .map(|s| s == "true")
        .unwrap_or(false);
    let language = db::get_setting(&conn, "language")
        .map(|s| crate::i18n::normalize_pref(&s).to_string())
        .unwrap_or_else(|| "auto".to_string());
    let proxy_cfg = crate::net::get_proxy_config();
    let proxy_url = if proxy_cfg.url.is_empty() {
        db::get_setting(&conn, "proxy_url")
            .filter(|s| s != "keyring:proxy")
            .unwrap_or_default()
    } else {
        proxy_cfg.url
    };
    Ok(SettingsPayload {
        volume,
        speed,
        eq_gains,
        eq_enabled,
        eq_preamp,
        eq_anti_clip,
        replay_gain,
        pitch_preserve,
        quality,
        quality_netease,
        quality_qq,
        quality_kugou,
        cache_limit,
        close_action,
        auto_update,
        wasapi_exclusive,
        language,
        proxy_mode: proxy_cfg.mode.as_str().to_string(),
        proxy_url,
    })
}

/// 设置界面语言（"auto" | "zh" | "en"），并即时同步托盘与桌面歌词窗口标题
#[tauri::command]
pub async fn set_language(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    lang: String,
    system_hint: Option<String>,
) -> Result<String, String> {
    use tauri::{Emitter, Manager};
    let normalized = crate::i18n::normalize_pref(&lang).to_string();
    {
        let conn = state.db.lock();
        db::save_setting(&conn, "language", &normalized)?;
    }
    if let Some(hint) = system_hint.as_deref() {
        crate::i18n::set_system_hint(Some(hint));
    }
    crate::i18n::set_preference(&normalized);
    crate::tray::refresh_tray_labels(&app);
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        let _ = w.set_title(crate::i18n::pick("桌面歌词", "Desktop Lyrics"));
    }
    let _ = app.emit(
        "app://language-changed",
        serde_json::json!({ "language": normalized }),
    );
    Ok(normalized)
}

/// 同步系统语言提示（macOS/Linux GUI 启动无 LANG 时由前端传入 navigator.language）
#[tauri::command]
pub async fn sync_system_lang(app: tauri::AppHandle, hint: String) -> Result<(), String> {
    use tauri::Manager;
    crate::i18n::set_system_hint(Some(&hint));
    if crate::i18n::get_preference() == "auto" {
        crate::tray::refresh_tray_labels(&app);
        if let Some(w) = app.get_webview_window("desktop-lyrics") {
            let _ = w.set_title(crate::i18n::pick("桌面歌词", "Desktop Lyrics"));
        }
    }
    Ok(())
}

/// 设置是否在启动时自动检查更新
#[tauri::command]
pub async fn set_auto_update(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let conn = state.db.lock();
    db::save_setting(&conn, "auto_update", if enabled { "true" } else { "false" })?;
    Ok(())
}

/// 设置网络代理模式与地址（"auto" | "custom" | "direct"），即时刷新全部 HTTP 连接池
#[tauri::command]
pub async fn set_proxy_config(
    state: State<'_, AppState>,
    mode: String,
    url: String,
) -> Result<serde_json::Value, String> {
    let applied = crate::net::set_proxy_config(&state, &mode, &url)?;
    Ok(json!({
        "mode": applied.mode.as_str(),
        "url": applied.url,
    }))
}

/// 测试代理服务器连通性（不修改已保存设置）
#[tauri::command]
pub async fn test_proxy_config(mode: String, url: String) -> Result<String, String> {
    super::blocking(move || crate::net::test_proxy_connectivity(&mode, &url)).await
}
/// 解析当前生效的缓存根目录：用户设置了 `cache_dir` 且非空则用之，否则回落默认 `app_data`
// 新目录可能尚不存在。沿最近的现有父目录解析符号链接和 Windows 长路径前缀。
fn comparable_path(path: &std::path::Path) -> std::path::PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    for ancestor in absolute.ancestors() {
        if let Ok(mut base) = ancestor.canonicalize() {
            for part in absolute
                .strip_prefix(ancestor)
                .unwrap_or(std::path::Path::new(""))
                .components()
            {
                match part {
                    std::path::Component::ParentDir => {
                        base.pop();
                    }
                    std::path::Component::Normal(name) => base.push(name),
                    _ => {}
                }
            }
            return base;
        }
    }
    absolute
}

/// 路径等值比较（Windows 不区分大小写且统一反斜杠；macOS/Linux 优先 canonicalize）
fn same_dir(a: &std::path::Path, b: &std::path::Path) -> bool {
    let ca = comparable_path(a);
    let cb = comparable_path(b);
    #[cfg(windows)]
    {
        ca.to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .eq_ignore_ascii_case(cb.to_string_lossy().trim_end_matches(['\\', '/']))
    }
    #[cfg(not(windows))]
    {
        ca == cb
    }
}

/// 判断 child 是否位于 parent 内部（防止将缓存目录迁入旧缓存子目录造成递归嵌套）
pub(super) fn is_subpath(child: &std::path::Path, parent: &std::path::Path) -> bool {
    let cc = comparable_path(child);
    let cp = comparable_path(parent);
    #[cfg(windows)]
    {
        let sc = cc.to_string_lossy().to_lowercase();
        let sp = cp.to_string_lossy().to_lowercase();
        let sp_norm = sp.trim_end_matches(['\\', '/']);
        sc == sp_norm || sc.starts_with(&format!("{sp_norm}\\"))
    }
    #[cfg(not(windows))]
    {
        cc.starts_with(&cp)
    }
}

/// No-clobber even across volumes: try a hard link first, otherwise copy
/// to a unique file on the target volume and publish only when complete.
fn move_file_safe(src: &std::path::Path, dst: &std::path::Path) -> Result<bool, String> {
    if dst.try_exists().map_err(|e| e.to_string())? {
        return Ok(false);
    }
    if std::fs::hard_link(src, dst).is_err() {
        let mut input = std::fs::File::open(src).map_err(|e| e.to_string())?;
        let mut tmp =
            tempfile::NamedTempFile::new_in(dst.parent().ok_or("Missing cache directory")?)
                .map_err(|e| e.to_string())?;
        std::io::copy(&mut input, &mut tmp).map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        if let Ok(mtime) = input.metadata().and_then(|m| m.modified()) {
            let _ = tmp.as_file().set_modified(mtime);
        }
        tmp.persist_noclobber(dst).map_err(|e| e.to_string())?;
    }
    let removed = std::fs::remove_file(src).is_ok();
    Ok(removed)
}

/// 迁移缓存子目录（downloads / cover-cache）内的全部完整缓存文件，跳过正在写入的 .part 临时文件
fn migrate_cache_subdir(
    old_dir: &std::path::Path,
    new_dir: &std::path::Path,
) -> Result<(u32, u32), String> {
    std::fs::create_dir_all(new_dir).map_err(|e| {
        crate::i18n::pick(
            format!("无法创建目标缓存目录: {e}"),
            format!("Failed to create target cache directory: {e}"),
        )
    })?;
    if !old_dir.exists() || same_dir(old_dir, new_dir) {
        return Ok((0, 0));
    }
    let mut moved = 0u32;
    let mut skipped = 0u32;
    let covers = old_dir.ends_with("cover-cache");
    for entry in crate::cache_dir::entries(old_dir, |n| {
        if covers {
            crate::cache_dir::cover_name(n)
        } else {
            crate::cache_dir::audio_name(n, false)
        }
    }) {
        let src = entry.path();
        let dst = new_dir.join(entry.file_name());
        match move_file_safe(&src, &dst) {
            Ok(true) => moved += 1,
            Ok(false) | Err(_) => skipped += 1,
        }
    }
    Ok((moved, skipped))
}

#[tauri::command]
pub async fn get_cache_dir(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let default_dir = state.app_data.clone();
    let custom = {
        let conn = state.db.lock();
        db::get_setting(&conn, "cache_dir").filter(|s| !s.trim().is_empty())
    };
    let is_custom = custom.is_some();
    let current = state
        .cache_root()
        .parent()
        .unwrap_or(&default_dir)
        .to_owned();
    Ok(json!({
        "dir": current.to_string_lossy(),
        "defaultDir": default_dir.to_string_lossy(),
        "isCustom": is_custom,
    }))
}

/// 修改缓存目录并自动迁移旧缓存内容（downloads + cover-cache）；
/// `dir` 为 None 或空串时恢复默认应用数据目录。
#[tauri::command]
pub async fn set_cache_dir(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    dir: Option<String>,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;

    let default_root = state.app_data.clone();
    let old_root = state.cache_root();
    let trimmed = dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let (new_root, is_custom) = match trimmed {
        Some(ref s) => {
            let p = std::path::PathBuf::from(s);
            if same_dir(&p, &default_root) {
                (default_root.clone(), false)
            } else {
                (p, true)
            }
        }
        None => (default_root.clone(), false),
    };

    if old_root.parent().is_some_and(|p| same_dir(p, &new_root)) {
        let val = if is_custom {
            new_root.to_string_lossy().into_owned()
        } else {
            String::new()
        };
        db::save_setting(&state.db.lock(), "cache_dir", &val)?;
        return Ok(json!({
            "dir": new_root.to_string_lossy(),
            "defaultDir": default_root.to_string_lossy(),
            "isCustom": is_custom,
            "moved": 0,
            "skipped": 0,
        }));
    }

    // 禁止迁移进旧的 downloads / cover-cache 内部（防递归嵌套）
    let old_dl = old_root.join("downloads");
    let old_cv = old_root.join("cover-cache");
    if is_subpath(&new_root, &old_dl) || is_subpath(&new_root, &old_cv) {
        return Err(crate::i18n::pick(
            "不能将缓存目录设置到当前缓存子目录内部",
            "Cannot set cache folder inside an existing cache subdirectory",
        )
        .into());
    }

    let save_dir = db::get_setting(&state.db.lock(), "save_dir").filter(|s| !s.is_empty());
    let managed = new_root.join("RustMusicCache-v2");
    if is_subpath(&new_root, &old_root)
        || save_dir.is_some_and(|p| is_subpath(std::path::Path::new(&p), &managed))
    {
        return Err(crate::i18n::pick(
            "缓存与下载目录不能重叠",
            "Cache and download directories overlap",
        )
        .into());
    }
    let new_root_task = new_root.clone();
    let (moved, skipped, managed_root) =
        super::blocking(move || -> Result<(u32, u32, std::path::PathBuf), String> {
            // 1. 创建目标目录并探测写权限（Windows/macOS/Linux 统一防只读/系统保护目录）
            std::fs::create_dir_all(&new_root_task).map_err(|e| {
                crate::i18n::pick(
                    format!("无法创建目标目录: {e}"),
                    format!("Cannot create target directory: {e}"),
                )
            })?;
            if is_subpath(&new_root_task, &old_dl) || is_subpath(&new_root_task, &old_cv) {
                return Err(crate::i18n::pick("不能嵌套缓存目录", "Nested cache directory").into());
            }
            static PROBE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let probe_seq = PROBE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let probe = new_root_task.join(format!(
                ".rustmusic_write_probe.{}.{probe_seq}",
                std::process::id()
            ));
            std::fs::File::create_new(&probe).map_err(|e| {
                crate::i18n::pick(
                    format!("目标目录不可写，请检查权限: {e}"),
                    format!("Target directory is not writable: {e}"),
                )
            })?;
            let _ = std::fs::remove_file(&probe);

            let new_root_task =
                crate::cache_dir::prepare(&new_root_task).map_err(|e| e.to_string())?;
            // 2. 安全迁移音频缓存（downloads）与封面缓存（cover-cache）
            let (m1, s1) = migrate_cache_subdir(&old_dl, &new_root_task.join("downloads"))?;
            let (m2, s2) = migrate_cache_subdir(&old_cv, &new_root_task.join("cover-cache"))?;

            Ok((m1 + m2, s1 + s2, new_root_task))
        })
        .await?;

    // 4. 放行新封面缓存目录的 Tauri asset:// 访问权限，确保前端封面立即正常渲染
    let _ = app
        .asset_protocol_scope()
        .allow_directory(managed_root.join("cover-cache"), true);

    // 5. 热切换引擎下载缓存目录 + 持久化设置
    {
        let conn = state.db.lock();
        let val = if is_custom {
            new_root.to_string_lossy().into_owned()
        } else {
            String::new()
        };
        db::save_setting(&conn, "cache_dir", &val)?;
        engine_clone(&state).set_downloads_dir(managed_root.join("downloads"));
    }

    Ok(json!({
        "dir": new_root.to_string_lossy(),
        "defaultDir": default_root.to_string_lossy(),
        "isCustom": is_custom,
        "moved": moved,
        "skipped": skipped,
    }))
}

#[tauri::command]
pub async fn clear_cache(state: State<'_, AppState>) -> Result<u32, String> {
    let eng = engine_clone(&state);
    let cover_dir = state.cache_root().join("cover-cache");
    let smtc_dir = state.app_data.join("covers").join("smtc");
    let file_n = super::blocking(move || {
        let mut n = eng.clear_cache();
        // 同步清理远程封面磁盘缓存（cover-cache）与 SMTC 封面缓存
        for dir in [&cover_dir, &smtc_dir] {
            if dir == &cover_dir && !crate::cache_dir::managed(dir) {
                continue;
            }
            if let Ok(rd) = std::fs::read_dir(dir) {
                for e in rd.flatten() {
                    if e.file_type().is_ok_and(|f| f.is_file())
                        && e.file_name()
                            .to_str()
                            .is_some_and(crate::cache_dir::cover_name)
                        && std::fs::remove_file(e.path()).is_ok()
                    {
                        n += 1;
                    }
                }
            }
        }
        crate::smtc::clear_cover_cache();
        Ok(n)
    })
    .await?;
    // 同步清理在线歌词与本地自动匹配缓存（保留用户手动匹配的 local_manual），
    // 让「清理全部缓存」真正能刷新过期/缺失翻译的歌词缓存
    let lyrics_n = {
        let conn = state.db.lock();
        db::clear_auto_lyrics_cache(&conn)
    };
    super::lyrics::clear_unmatched_local_cache();
    let bili_n = crate::bilibili::clear_lyric_cache();
    Ok(file_n.saturating_add(lyrics_n).saturating_add(bili_n))
}

/// 当前缓存占用（bytes）与文件数（含音频缓存与 cover-cache 远程封面缓存）
#[tauri::command]
pub async fn cache_stats(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let eng = engine_clone(&state);
    let cover_dir = state.cache_root().join("cover-cache");
    super::blocking(move || {
        let (mut bytes, mut files) = eng.cache_usage();
        {
            for e in crate::cache_dir::entries(&cover_dir, crate::cache_dir::cover_name) {
                if let Ok(meta) = e.metadata() {
                    if meta.is_file() {
                        bytes += meta.len();
                        files += 1;
                    }
                }
            }
        }
        Ok(json!({ "bytes": bytes, "files": files }))
    })
    .await
}

/// 设置缓存上限（bytes，0 = 不限制）；超限立即 LRU 清理
#[tauri::command]
pub async fn set_cache_limit(state: State<'_, AppState>, bytes: u64) -> Result<(), String> {
    {
        let conn = state.db.lock();
        db::save_setting(&conn, "cache_limit", &bytes.to_string())?;
    }
    let eng = engine_clone(&state);
    super::blocking(move || {
        eng.set_cache_limit(bytes);
        Ok(())
    })
    .await
}

/// 获取系统级全局快捷键当前配置与注册状态（含冲突键列表）
#[tauri::command]
pub async fn global_hotkeys_get(
    app: tauri::AppHandle,
) -> Result<crate::global_hotkey::GlobalHotkeysStatus, String> {
    Ok(crate::global_hotkey::current_status(&app))
}

/// 更新并立即重注册系统级全局快捷键（持久化至 settings 表）
#[tauri::command]
pub async fn global_hotkeys_set(
    app: tauri::AppHandle,
    config: crate::global_hotkey::GlobalHotkeysConfig,
) -> Result<crate::global_hotkey::GlobalHotkeysStatus, String> {
    let task_app = app.clone();
    super::blocking(move || Ok(crate::global_hotkey::update(&task_app, config))).await
}
#[cfg(test)]
mod cache_path_tests {
    use super::*;
    #[test]
    fn migration_protects_foreign_files_and_existing_destinations() {
        let tmp = tempfile::tempdir().unwrap();
        let from = crate::cache_dir::prepare(&tmp.path().join("a"))
            .unwrap()
            .join("downloads");
        let to = crate::cache_dir::prepare(&tmp.path().join("b"))
            .unwrap()
            .join("downloads");
        let name = "a".repeat(64) + "-00.mp3";
        let other = "b".repeat(64) + "-00.mp3";
        for file in [
            "personal.mp3",
            "qq-private.mp3",
            "partial.part",
            &name,
            &other,
        ] {
            std::fs::write(from.join(file), "old").unwrap();
        }
        std::fs::write(to.join(&name), "existing").unwrap();
        assert_eq!(migrate_cache_subdir(&from, &to).unwrap(), (1, 1));
        assert_eq!(std::fs::read_to_string(to.join(&name)).unwrap(), "existing");
        for file in ["personal.mp3", "qq-private.mp3", "partial.part", &name] {
            assert_eq!(std::fs::read_to_string(from.join(file)).unwrap(), "old");
        }
        assert!(to.join(other).exists());
    }

    #[test]
    fn detects_missing_descendant_and_parent_components() {
        let root = std::env::current_dir().unwrap();
        assert!(is_subpath(&root.join("not-created/cache"), &root));
        assert!(same_dir(&root.join("not-created/.."), &root));
        assert!(!is_subpath(&root.join("cache-other"), &root.join("cache")));
    }
}
