//! 应用杂项：asset 放行 / 皮肤图压缩 / 应用信息 / 封面取色 / 桌面歌词窗口 / 打开链接

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;
use crate::AppState;
use std::io::Read;
/// 进入迷你小窗模式：记录原窗口尺寸位置，窗口缩为紧凑小窗
#[tauri::command]
pub async fn enter_mini_mode(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let is_max = w.is_maximized().unwrap_or(false);
        if is_max {
            let _ = w.unmaximize();
        }
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            let geom = format!(
                "{},{},{},{},{}",
                pos.x,
                pos.y,
                size.width,
                size.height,
                if is_max { 1 } else { 0 }
            );
            let _ = db::set_setting(&conn, "main_prev_geom", &geom);
        }
        let mini_size = {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            db::get_setting(&conn, "mini_prev_size").and_then(|s| {
                let p: Vec<f64> = s.split(',').filter_map(|v| v.parse().ok()).collect();
                if p.len() == 2
                    && p[0].is_finite()
                    && p[1].is_finite()
                    && (300.0..=1200.0).contains(&p[0])
                    && (70.0..=900.0).contains(&p[1])
                {
                    Some((p[0], p[1]))
                } else {
                    None
                }
            })
        };
        let (mini_w, mini_h) = mini_size.unwrap_or((360.0, 118.0));
        let _ = w.set_min_size(Some(tauri::LogicalSize::new(300.0, 70.0)));
        let _ = w.set_size(tauri::LogicalSize::new(mini_w, mini_h));
        let _ = w.set_always_on_top(true);
    }
    Ok(())
}

/// 退出迷你小窗模式：保存迷你窗自定义尺寸，还原为主窗口并恢复原尺寸位置
#[tauri::command]
pub async fn exit_mini_mode(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        if let (Ok(size), Ok(sf)) = (w.inner_size(), w.scale_factor()) {
            if sf > 0.0 {
                let lw = (size.width as f64 / sf).round();
                let lh = (size.height as f64 / sf).round();
                if (300.0..=1200.0).contains(&lw) && (70.0..=900.0).contains(&lh) {
                    let st = app.state::<AppState>();
                    let conn = st.db.lock();
                    let _ = db::set_setting(&conn, "mini_prev_size", &format!("{lw},{lh}"));
                }
            }
        }
        let _ = w.set_always_on_top(false);

        let saved = {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            db::get_setting(&conn, "main_prev_geom")
        };
        let mut restored = false;
        if let Some(s) = saved {
            let p: Vec<f64> = s.split(',').filter_map(|v| v.parse().ok()).collect();
            if p.len() == 5 {
                let (x, y, width, height, is_max) = (p[0], p[1], p[2], p[3], p[4] > 0.5);
                if width >= 600.0 && height >= 400.0 {
                    let sf = w.scale_factor().unwrap_or(1.0);
                    let min_w = (880.0 * sf).round();
                    let min_h = (600.0 * sf).round();
                    let _ = w.set_min_size(Some(tauri::LogicalSize::new(880.0, 600.0)));
                    let _ = w.set_size(tauri::PhysicalSize::new(
                        width.max(min_w) as u32,
                        height.max(min_h) as u32,
                    ));
                    let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
                    if is_max {
                        let _ = w.maximize();
                    }
                    restored = true;
                }
            }
        }
        if !restored {
            let _ = w.set_min_size(Some(tauri::LogicalSize::new(880.0, 600.0)));
            let _ = w.set_size(tauri::LogicalSize::new(1280.0, 880.0));
            let _ = w.center();
        }
    }
    Ok(())
}

/// 主动回收应用与 WebView2 工作集内存（前端在皮肤/主题/播放页/视图切换后调用）
#[tauri::command]
pub fn trim_memory() {
    crate::webview_suspend::trim_app_memory();
}

/// 主窗口 WebView 从挂起恢复并完成首两帧重绘后的回执（触发后端即刻显窗，消除固定等待延迟）
#[tauri::command]
pub fn main_paint_ready(app: AppHandle) {
    crate::webview_suspend::notify_main_paint_ready(&app);
}

/// 原子拉取主窗挂起期间缓存在 Rust 侧的确定性唤醒事件队列（player://ended、media://control 等）。
/// 前端在 webview://resumed 同步完播放快照后立即调用，确保状态先对齐、事件不丢失不乱序。
#[tauri::command]
pub fn drain_wake_events(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Vec<(String, serde_json::Value)> {
    let events: Vec<(String, serde_json::Value)> = {
        let mut q = state.pending_wake_events.lock();
        if q.is_empty() {
            return Vec::new();
        }
        q.drain(..).collect()
    };
    let hidden = app
        .get_webview_window("main")
        .map(|w| !w.is_visible().unwrap_or(true))
        .unwrap_or(false);
    if hidden {
        crate::webview_suspend::schedule_resuspend(&app);
    }
    events
}

// ---------- 主窗口位置与尺寸持久化 ----------

static MAIN_GEOM_TX: std::sync::Mutex<Option<std::sync::mpsc::Sender<()>>> =
    std::sync::Mutex::new(None);

/// 采集主窗口当前几何（物理像素 "x,y,w,h,max"）。
/// 最小化、全屏或迷你小窗模式（逻辑宽 < 1200）时返回 None，避免污染主窗口记忆。
fn capture_main_geom(app: &AppHandle) -> Option<(i32, i32, u32, u32, bool)> {
    let w = app.get_webview_window("main")?;
    if !w.is_visible().unwrap_or(false)
        || w.is_minimized().unwrap_or(false)
        || w.is_fullscreen().unwrap_or(false)
    {
        return None;
    }
    let is_max = w.is_maximized().unwrap_or(false);
    let sf = w.scale_factor().unwrap_or(1.0);
    let size = w.outer_size().ok()?;
    let pos = w.outer_position().ok()?;
    let lw = size.width as f64 / sf;
    let lh = size.height as f64 / sf;
    // 迷你模式窗口尺寸远小于主窗最小宽度（880x600），高于 760x520 的窄窗/半屏贴靠均正常持久化
    if !is_max && (lw < 760.0 || lh < 520.0) {
        return None;
    }
    Some((pos.x, pos.y, size.width, size.height, is_max))
}

fn save_main_geom_to_db(app: &AppHandle, captured: (i32, i32, u32, u32, bool)) {
    let (x, y, width, height, is_max) = captured;
    let st = app.state::<AppState>();
    let conn = st.db.lock();
    let val = if is_max {
        // 最大化时保留上一次正常态的 x,y,w,h，仅把 max 标志置 1，还原窗口时仍回到原位置
        if let Some(prev) = db::get_setting(&conn, "main_win_geom") {
            let p: Vec<i64> = prev.split(',').filter_map(|v| v.parse().ok()).collect();
            if p.len() == 5 && p[2] >= 600 && p[3] >= 400 {
                format!("{},{},{},{},1", p[0], p[1], p[2], p[3])
            } else {
                format!("{x},{y},{width},{height},1")
            }
        } else {
            format!("{x},{y},{width},{height},1")
        }
    } else {
        format!("{x},{y},{width},{height},0")
    };
    let _ = db::set_setting(&conn, "main_win_geom", &val);
}

/// 在 UI 事件循环线程安全保存主窗位置：主线程仅读几何，SQLite 写丢到后台阻塞池
pub(crate) fn persist_main_geom_async(app: &AppHandle) {
    if let Some(cap) = capture_main_geom(app) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            save_main_geom_to_db(&app, cap);
        });
    }
}

/// 主窗口移动/缩放防抖落盘（静止 400ms 后写库，不拖慢拖拽帧率）
pub(crate) fn schedule_persist_main_geom(app: &AppHandle) {
    let mut guard = MAIN_GEOM_TX.lock().unwrap();
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        *guard = Some(tx);
        let app = app.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(std::time::Duration::from_millis(400));
                while rx.try_recv().is_ok() {}
                if let Some(cap) = capture_main_geom(&app) {
                    save_main_geom_to_db(&app, cap);
                }
            }
        });
    }
    let _ = guard.as_ref().unwrap().send(());
}

/// 启动时恢复主窗口位置与尺寸（校验目标区域至少与一块在线显示器相交，防止拔掉副屏后窗口跑出屏幕外）
pub(crate) fn restore_main_geom(app: &AppHandle, conn: &rusqlite::Connection) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    let Some(raw) = db::get_setting(conn, "main_win_geom") else {
        return;
    };
    let p: Vec<i64> = raw.split(',').filter_map(|v| v.parse().ok()).collect();
    if p.len() != 5 {
        return;
    }
    let (x, y, width, height, is_max) = (p[0] as i32, p[1] as i32, p[2] as u32, p[3] as u32, p[4] != 0);
    if width < 600 || height < 400 {
        return;
    }
    // 校验目标窗口至少有 120x80 物理像素落在某块当前显示器内
    let visible_on_any_monitor = app
        .available_monitors()
        .ok()
        .map(|mons| {
            if mons.is_empty() {
                return true;
            }
            let wx1 = x as i64;
            let wy1 = y as i64;
            let wx2 = wx1 + width as i64;
            let wy2 = wy1 + height as i64;
            mons.iter().any(|m| {
                let mp = m.position();
                let ms = m.size();
                let mx1 = mp.x as i64;
                let my1 = mp.y as i64;
                let mx2 = mx1 + ms.width as i64;
                let my2 = my1 + ms.height as i64;
                let ov_w = (wx2.min(mx2) - wx1.max(mx1)).max(0);
                let ov_h = (wy2.min(my2) - wy1.max(my1)).max(0);
                ov_w >= 120 && ov_h >= 80
            })
        })
        .unwrap_or(false);
    if !visible_on_any_monitor {
        return;
    }
    let sf = w.scale_factor().unwrap_or(1.0);
    let min_w = (880.0 * sf).round() as u32;
    let min_h = (600.0 * sf).round() as u32;
    let _ = w.set_size(tauri::PhysicalSize::new(width.max(min_w), height.max(min_h)));
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    if is_max {
        let _ = w.maximize();
    }
}

/// 运行时放行 asset 协议路径：自定义皮肤图片可能在用户目录任意位置；
/// 仅允许真实存在的常规图片文件，防止放行任意敏感文件
#[tauri::command]
pub async fn asset_scope_allow(app: AppHandle, path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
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
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif" | "svg"
    ) {
        return Err(crate::i18n::pick("仅允许放行图片文件", "Only image files are allowed").into());
    }
    app.asset_protocol_scope()
        .allow_file(p)
        .map_err(|e| e.to_string())
}

/// 自定义皮肤图的展示用副本：全部持久化拷贝至 `$APPDATA/skins/` 目录，
/// 确保软件重启后仍落于 `tauri.conf.json` 的 `$APPDATA/**` asset 放行范围内（杜绝重启 403）。
/// 超过 1920px 的静态图同步缩放重存，避免 4K/8K 壁纸解码常驻数十至上百 MB；动图与小图直接拷贝。
#[tauri::command]
pub async fn prepare_skin_image(
    state: State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    let app_data = state.app_data.clone();
    super::blocking(move || prepare_skin_image_task(app_data, path)).await
}

/// 删除用户从自定义壁纸列表移除的 `$APPDATA/skins/` 副本，防止孤儿文件无限累积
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

/// 同步任务体：整图解码 + 缩放重存或拷贝至 `$APPDATA/skins/`
fn prepare_skin_image_task(app_data: std::path::PathBuf, path: String) -> Result<String, String> {
    let src = std::path::Path::new(&path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif"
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
    // 目标名绑定来源路径 + 内容版本：换图/改图后不会读到旧副本
    let mut h = std::collections::hash_map::DefaultHasher::new();
    use std::hash::{Hash, Hasher};
    path.hash(&mut h);
    mtime.hash(&mut h);
    size.hash(&mut h);
    let stem = format!("{:016x}", h.finish());

    let dir = app_data.join("skins");
    let _ = std::fs::create_dir_all(&dir);

    // 动图直接拷贝到 $APPDATA/skins/，保留动画且重启后仍在 asset 放行范围内
    if ext == "gif" {
        let dest = dir.join(format!("{stem}.gif"));
        if !dest.exists() {
            std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
        }
        return Ok(dest.to_string_lossy().into_owned());
    }

    // 已有副本直接复用（重复选同一张图不重复解码）
    for candidate_ext in ["png", "jpg", ext.as_str()] {
        let hit = dir.join(format!("{stem}.{candidate_ext}"));
        if hit.exists() {
            return Ok(hit.to_string_lossy().into_owned());
        }
    }

    // 先廉价读尺寸：≤1920 的图不做整图解码，直接拷贝到 $APPDATA/skins/
    let (w, h) = image::ImageReader::open(src)
        .ok()
        .and_then(|r| r.with_guessed_format().ok())
        .and_then(|r| r.into_dimensions().ok())
        .ok_or_else(|| crate::i18n::pick("读取图片信息失败", "Failed to read image dimensions").to_string())?;
    if w <= 1920 && h <= 1920 {
        let dest = dir.join(format!("{stem}.{ext}"));
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
        return Ok(dest.to_string_lossy().into_owned());
    }

    let img = image::open(src).map_err(|e| e.to_string())?;
    let small = img.thumbnail(1920, 1920);
    // 带透明通道的图存 PNG 保持透明；照片存 JPEG 体积小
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
#[tauri::command]
pub async fn get_app_info(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    Ok(json!({
        "version": app.package_info().version.to_string(),
        "dataDir": state.app_data.to_string_lossy(),
        // 运行平台（"windows" / "linux" / "macos"）：前端据此决定
        // WASAPI 独占开关、自动更新安装等平台专属 UI 的显隐
        "platform": std::env::consts::OS,
        "systemLang": crate::i18n::system_lang_code(),
    }))
}
// ---------- 封面取色（服务端，绕过 QQ 封面域无 CORS 的限制） ----------

/// 若封面为逻辑 URI `nd-cover://<id>`，按当前保存的 Navidrome 凭据按需签出真实 URL
pub(crate) fn resolve_cover_url_if_nd(state: &AppState, url: &str) -> Result<String, String> {
    if let Some(cover_id) = url.strip_prefix("nd-cover://") {
        let (server, username) = {
            let conn = state.db.lock();
            (
                db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
                db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
            )
        };
        if server.is_empty() {
            return Err(crate::i18n::pick(
                "尚未连接 Navidrome 服务器",
                "Not connected to a Navidrome server",
            )
            .into());
        }
        return crate::navidrome::resolve_cover_url(&server, &username, cover_id);
    }
    Ok(url.to_string())
}

/// 远程封面图经后端拉取：封面 <img> 不直连 CDN，改走本命令落盘后的
/// asset 协议地址。支持 `http(s)://` 与逻辑 Navidrome `nd-cover://` URI；
/// 落盘时自动裁剪白边、大图缩至 600px 并同步生成 160px `_s.jpg` 列表缩略图，
/// 且按 200 MB 上限周期执行 LRU 清理，防止缓存目录无限膨胀。
#[tauri::command]
pub async fn fetch_cover(state: State<'_, AppState>, url: String) -> Result<String, String> {
    let cache_root = super::settings::resolve_cache_root(&state);
    let resolved = resolve_cover_url_if_nd(&state, url.trim())?;
    super::blocking(move || fetch_cover_task(cache_root, url, resolved)).await
}

/// 封面磁盘缓存键归一：Navidrome getCoverArt 携带动态鉴权参数 s/t，
/// 剥离易变鉴权段后跨重启也能稳定命中同一缓存文件
fn cover_cache_key(url: &str) -> String {
    if url.starts_with("nd-cover://") {
        return url.to_string();
    }
    if !url.contains("/rest/getCoverArt") {
        return url.to_string();
    }
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let mut kept: Vec<&str> = query
        .split('&')
        .filter(|kv| !kv.starts_with("s=") && !kv.starts_with("t="))
        .collect();
    kept.sort_unstable();
    format!("{base}?{}", kept.join("&"))
}

/// 封面缓存目录 LRU 上限（200 MB）：每写入 32 次检查一次，超限时删最旧文件
fn maybe_evict_cover_cache(dir: &std::path::Path) {
    const COVER_CACHE_MAX_BYTES: u64 = 200 * 1024 * 1024;
    static WRITE_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if WRITE_COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 32 != 0 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total = 0u64;
    for e in rd.flatten() {
        let p = e.path();
        if !p.is_file() {
            continue;
        }
        if let Ok(meta) = e.metadata() {
            let len = meta.len();
            let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            total += len;
            entries.push((p, len, mtime));
        }
    }
    if total <= COVER_CACHE_MAX_BYTES {
        return;
    }
    entries.sort_by(|a, b| a.2.cmp(&b.2)); // 旧 -> 新
    let target = (COVER_CACHE_MAX_BYTES * 8) / 10;
    for (p, len, _) in entries {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

fn fetch_cover_task(
    app_data: std::path::PathBuf,
    raw_url: String,
    resolved_url: String,
) -> Result<String, String> {
    if !resolved_url.starts_with("http://") && !resolved_url.starts_with("https://") {
        return Err(crate::i18n::pick("不支持的封面地址", "Unsupported cover URL").into());
    }
    // 缓存名 = 版本前缀 + 归一键哈希 + 扩展名（跨重启零重复下载）
    let cache_key = cover_cache_key(raw_url.trim());
    let mut h = std::collections::hash_map::DefaultHasher::new();
    use std::hash::{Hash, Hasher};
    "v2:".hash(&mut h);
    cache_key.hash(&mut h);
    let stem = format!("{:016x}", h.finish());
    let ext = if resolved_url.contains(".png") {
        "png"
    } else {
        "jpg"
    };

    let dir = app_data.join("cover-cache");
    let _ = std::fs::create_dir_all(&dir);
    let dest = dir.join(format!("{stem}.{ext}"));
    if dest.exists() && dest.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        let _ = filetime::set_file_mtime(
            &dest,
            filetime::FileTime::from_system_time(std::time::SystemTime::now()),
        );
        return Ok(dest.to_string_lossy().into_owned());
    }

    // 网易云 CDN 原图常为 1500~3000px，自动附带 ?param=500y500 降低传输与解码内存
    let req_url = if resolved_url.contains("music.126.net") && !resolved_url.contains("param=") {
        let sep = if resolved_url.contains('?') { '&' } else { '?' };
        format!("{resolved_url}{sep}param=500y500")
    } else {
        resolved_url.clone()
    };
    let is_nd =
        raw_url.trim().starts_with("nd-cover://") || req_url.contains("/rest/getCoverArt");

    let resp = if is_nd {
        crate::net::call_direct_then_proxy(&req_url, std::time::Duration::from_secs(10), |agent| {
            agent
                .get(&req_url)
                .set("User-Agent", "Mozilla/5.0")
                .timeout(std::time::Duration::from_secs(10))
                .call()
        })
    } else {
        let mut req = crate::net::shared_agent()
            .get(&req_url)
            .set("User-Agent", "Mozilla/5.0")
            .timeout(std::time::Duration::from_secs(10));
        if req_url.contains("hdslb.com") || req_url.contains("bilibili.com") {
            req = req.set("Referer", "https://www.bilibili.com/");
        } else if req_url.contains("gtimg.cn") || req_url.contains("qq.com") {
            req = req.set("Referer", "https://y.qq.com/");
        }
        req.call()
    }
    .map_err(|e| {
        let msg = crate::net::sanitize_err(&e);
        crate::i18n::pick(
            format!("封面下载失败: {msg}"),
            format!("Cover download failed: {msg}"),
        )
    })?;
    let mut buf = Vec::new();
    resp.into_reader()
        .take(8 * 1024 * 1024)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if buf.len() < 64 {
        return Err(crate::i18n::pick("封面内容为空", "Cover image is empty").into());
    }
    // 先写临时文件再原子重命名，避免同一专辑多行并发下载把缓存文件写花；
    // 叠加单调递增序号避免 Windows 低精度时钟下并发撞名
    static COVER_TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = COVER_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!("{stem}.{now_ns}.{seq}.tmp"));
    let thumb_dest = dir.join(format!("{stem}_s.jpg"));
    let thumb_tmp = dir.join(format!("{stem}_s.{now_ns}.{seq}.tmp"));

    // 自动裁剪非正方形白边 + 大图缩放到 ≤600px + 生成 160px 列表缩略图 `_s.jpg`
    let mut wrote_processed = false;
    if let Ok(img) = image::load_from_memory(&buf) {
        let (trimmed, changed) = crate::library::trim_scan_white_border(img);
        // 列表专用 160px 缩略图（仅数 KB，大幅降低虚拟列表解码内存）
        if !thumb_dest.exists() {
            let small = trimmed.thumbnail(160, 160);
            if small
                .to_rgb8()
                .save_with_format(&thumb_tmp, image::ImageFormat::Jpeg)
                .is_ok()
            {
                if std::fs::rename(&thumb_tmp, &thumb_dest).is_err() {
                    let _ = std::fs::remove_file(&thumb_tmp);
                }
            } else {
                let _ = std::fs::remove_file(&thumb_tmp);
            }
        }
        let oversized = trimmed.width() > 600 || trimmed.height() > 600;
        if changed || oversized {
            let final_img = if oversized {
                trimmed.thumbnail(600, 600)
            } else {
                trimmed
            };
            let fmt = if ext == "png" {
                image::ImageFormat::Png
            } else {
                image::ImageFormat::Jpeg
            };
            if final_img.to_rgb8().save_with_format(&tmp, fmt).is_ok() {
                if std::fs::rename(&tmp, &dest).is_ok() || dest.exists() {
                    let _ = std::fs::remove_file(&tmp);
                    wrote_processed = true;
                }
            }
            if !wrote_processed {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
    if !wrote_processed {
        std::fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
        if let Err(e) = std::fs::rename(&tmp, &dest) {
            let _ = std::fs::remove_file(&tmp);
            if !dest.exists() {
                return Err(e.to_string());
            }
        }
    }
    maybe_evict_cover_cache(&dir);
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn extract_cover_palette(
    state: State<'_, AppState>,
    url: String,
) -> Result<Vec<String>, String> {
    let raw = url.trim().to_string();
    let resolved = if raw.starts_with("nd-cover://") {
        resolve_cover_url_if_nd(&state, &raw)?
    } else {
        raw.clone()
    };
    super::blocking(move || extract_cover_palette_task(raw, resolved)).await
}

/// 从图像字节提取 3~4 个代表色（HSL 字符串）：
/// - 12 桶色相分桶（30°/桶），高饱和像素加权，挑出彼此色相可区分的代表色
/// - 保留真实明度区间（24%~72%），由前端按深/浅主题各自映射为深邃氛围或清透粉彩
/// - 纯黑白/低饱和灰度封面保留低饱和中性调，不强行染成假红色；单色封面自动补齐邻近和谐色
fn extract_palette_from_bytes(buf: &[u8]) -> Result<Vec<String>, String> {
    let img = image::load_from_memory(buf).map_err(|e| e.to_string())?;
    let rgb = img.thumbnail(48, 48).to_rgb8();

    // 12 个色相桶（每桶 30°），统计加权 RGB 均值与权重
    let mut buckets: std::collections::BTreeMap<i64, (f64, f64, f64, f64)> =
        std::collections::BTreeMap::new();
    let mut chrom_pixels = 0usize;
    let mut valid_pixels = 0usize;
    let mut neutral_acc = (0.0f64, 0.0f64, 0.0f64, 0.0f64);

    for p in rgb.pixels() {
        let (r, g, b) = (
            p[0] as f64 / 255.0,
            p[1] as f64 / 255.0,
            p[2] as f64 / 255.0,
        );
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let lum = r * 0.299 + g * 0.587 + b * 0.114;
        if lum < 0.05 || lum > 0.96 {
            continue;
        }
        valid_pixels += 1;
        let sat = if max <= 1e-6 { 0.0 } else { (max - min) / max };
        if sat < 0.14 {
            neutral_acc.0 += r;
            neutral_acc.1 += g;
            neutral_acc.2 += b;
            neutral_acc.3 += 1.0;
            continue;
        }
        chrom_pixels += 1;
        let d = max - min;
        let mut hue = 0.0;
        if d > 1e-6 {
            if max == r {
                hue = ((g - b) / d) % 6.0;
            } else if max == g {
                hue = (b - r) / d + 2.0;
            } else {
                hue = (r - g) / d + 4.0;
            }
            hue *= 60.0;
            if hue < 0.0 {
                hue += 360.0;
            }
        }
        let bucket = ((hue / 30.0).floor() as i64).rem_euclid(12);
        // 饱和度与中等明度双加权：让封面真正有辨识度的主题色胜出，不被灰底淹没
        let mid_bonus = 1.0 - ((lum - 0.5).abs() * 0.65);
        let w = (0.25 + sat * sat * 2.4) * mid_bonus.max(0.35);
        let e = buckets.entry(bucket).or_insert((0.0, 0.0, 0.0, 0.0));
        e.0 += r * w;
        e.1 += g * w;
        e.2 += b * w;
        e.3 += w;
    }

    let rgb_to_hsl = |r: f64, g: f64, b: f64| -> (f64, f64, f64) {
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let l = (max + min) / 2.0;
        let d = max - min;
        if d <= 1e-6 {
            return (0.0, 0.0, l);
        }
        let s = d / (1.0 - (2.0 * l - 1.0).abs()).max(1e-6);
        let mut h = if max == r {
            ((g - b) / d) % 6.0
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        h *= 60.0;
        if h < 0.0 {
            h += 360.0;
        }
        (h, s.clamp(0.0, 1.0), l.clamp(0.0, 1.0))
    };

    let fmt_hsl = |h: f64, s: f64, l: f64| -> String {
        format!(
            "hsl({}, {:.0}%, {:.0}%)",
            (h.rem_euclid(360.0)).round() as i64 % 360,
            s.clamp(0.0, 1.0) * 100.0,
            l.clamp(0.0, 1.0) * 100.0
        )
    };

    // 黑白/极低饱和封面：保留克制的中性石板/暖灰色阶，避免强行增饱和出现虚假色偏
    if valid_pixels == 0 || (chrom_pixels as f64) < (valid_pixels as f64) * 0.06 || buckets.is_empty()
    {
        let (h, s, l) = if neutral_acc.3 > 0.0 {
            let inv = 1.0 / neutral_acc.3;
            rgb_to_hsl(neutral_acc.0 * inv, neutral_acc.1 * inv, neutral_acc.2 * inv)
        } else {
            (210.0, 0.06, 0.45)
        };
        let s_n = s.min(0.14);
        let l_base = l.clamp(0.32, 0.62);
        return Ok(vec![
            fmt_hsl(h, s_n, l_base),
            fmt_hsl(h, (s_n * 0.75).min(0.10), (l_base + 0.10).min(0.72)),
            fmt_hsl(h, (s_n * 0.5).min(0.08), (l_base - 0.10).max(0.24)),
        ]);
    }

    let mut ranked: Vec<(f64, f64, f64, f64)> = buckets.into_values().collect();
    ranked.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));

    // 优先挑选色相差 >= 24° 的多色，避免 4 个色全挤在同一小段
    let mut picked: Vec<(f64, f64, f64)> = Vec::new();
    let mut skipped: Vec<(f64, f64, f64)> = Vec::new();
    for &(r, g, b, w) in &ranked {
        let inv = 1.0 / w.max(1e-6);
        let (h, s, l) = rgb_to_hsl(
            (r * inv).clamp(0.0, 1.0),
            (g * inv).clamp(0.0, 1.0),
            (b * inv).clamp(0.0, 1.0),
        );
        let too_close = picked.iter().any(|&(ph, _, _)| {
            let diff = (h - ph).abs();
            diff.min(360.0 - diff) < 24.0
        });
        if !too_close {
            picked.push((h, s, l));
            if picked.len() >= 4 {
                break;
            }
        } else {
            skipped.push((h, s, l));
        }
    }
    for c in skipped {
        if picked.len() >= 4 {
            break;
        }
        picked.push(c);
    }

    // 单色封面自动补齐邻近和谐色，确保流动渐变至少有 3 个层次
    if let Some(&(h0, s0, l0)) = picked.first() {
        if picked.len() == 1 {
            picked.push(((h0 + 22.0) % 360.0, (s0 * 0.92).max(0.32), (l0 + 0.08).min(0.70)));
            picked.push(((h0 + 338.0) % 360.0, (s0 * 0.85).max(0.28), (l0 - 0.08).max(0.24)));
        } else if picked.len() == 2 {
            let (_h1, s1, l1) = picked[1];
            picked.push((
                (h0 + 18.0) % 360.0,
                ((s0 + s1) * 0.45).max(0.30),
                ((l0 + l1) * 0.5).clamp(0.28, 0.68),
            ));
        }
    }

    let out = picked
        .into_iter()
        .map(|(h, s, l)| {
            let s_out = (s * 1.12).clamp(0.34, 0.92);
            let l_out = l.clamp(0.26, 0.72);
            fmt_hsl(h, s_out, l_out)
        })
        .collect();
    Ok(out)
}

/// 同步任务体：支持本地封面文件路径、远程 HTTP(S) 封面直链与逻辑 `nd-cover://`
fn extract_cover_palette_task(raw_url: String, resolved_url: String) -> Result<Vec<String>, String> {
    let raw = raw_url.trim();
    if raw.is_empty() {
        return Ok(vec![]);
    }

    // 进程内取色缓存（容量 128）：切回播放页或重复播同一张专辑 0ms 秒出
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<(std::collections::HashMap<String, Vec<String>>, Vec<String>)>,
    > = std::sync::OnceLock::new();
    let cache =
        CACHE.get_or_init(|| std::sync::Mutex::new((std::collections::HashMap::new(), Vec::new())));
    let cache_key = cover_cache_key(raw);
    if let Some(hit) = cache.lock().ok().and_then(|g| g.0.get(&cache_key).cloned()) {
        return Ok(hit);
    }

    let resolved = resolved_url.trim();
    let buf: Vec<u8> = if resolved.starts_with("http://") || resolved.starts_with("https://") {
        // 网易云 CDN 支持 ?param=WxH 出缩略图，避免下载数 MB 原图
        let req_url = if resolved.contains("music.126.net") && !resolved.contains("param=") {
            let sep = if resolved.contains('?') { '&' } else { '?' };
            format!("{resolved}{sep}param=350y350")
        } else {
            resolved.to_string()
        };
        let referer = if req_url.contains("hdslb.com") || req_url.contains("bilibili.com") {
            Some("https://www.bilibili.com/")
        } else if req_url.contains("gtimg.cn") || req_url.contains("qq.com") {
            Some("https://y.qq.com/")
        } else {
            None
        };
        let is_nd_cover = raw.starts_with("nd-cover://") || req_url.contains("/rest/getCoverArt");
        let mut tmp: Vec<u8> = Vec::new();
        for _ in 0..2 {
            tmp.clear();
            let call_res = if is_nd_cover {
                crate::net::call_direct_then_proxy(
                    &req_url,
                    std::time::Duration::from_secs(10),
                    |agent| {
                        agent
                            .get(&req_url)
                            .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
                            .timeout(std::time::Duration::from_secs(10))
                            .call()
                    },
                )
            } else {
                let mut req = crate::net::shared_agent()
                    .get(&req_url)
                    .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
                    .timeout(std::time::Duration::from_secs(10));
                if let Some(r) = referer {
                    req = req.set("Referer", r);
                }
                req.call()
            };
            let ok = match call_res {
                Ok(resp) => resp
                    .into_reader()
                    .take(12 * 1024 * 1024)
                    .read_to_end(&mut tmp)
                    .is_ok(),
                Err(_) => false,
            };
            if ok && !tmp.is_empty() {
                break;
            }
        }
        tmp
    } else {
        // 本地封面路径（资料库封面缓存、远程封面落盘路径等）：校验图片后缀与 16MB 上限防 OOM
        let p = std::path::Path::new(raw);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !p.is_file()
            || !matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif"
            )
            || p.metadata().map(|m| m.len() > 16 * 1024 * 1024).unwrap_or(true)
        {
            return Ok(vec![]);
        }
        std::fs::read(p).unwrap_or_default()
    };

    if buf.is_empty() {
        return Ok(vec![]);
    }
    let out = extract_palette_from_bytes(&buf)?;
    if !out.is_empty() {
        if let Ok(mut g) = cache.lock() {
            let (map, order) = &mut *g;
            if !map.contains_key(&cache_key) {
                order.push(cache_key.clone());
                while order.len() > 128 {
                    let old = order.remove(0);
                    map.remove(&old);
                }
            }
            map.insert(cache_key, out.clone());
        }
    }
    Ok(out)
}
// ---------- 桌面歌词窗口 ----------

/// 几何持久化的防抖信号通道（拖动/缩放期间 Moved/Resized 事件连发，
/// 逐事件直接写库等于每像素一次 SQLite 写）
static DLYRICS_GEOM_TX: std::sync::Mutex<Option<std::sync::mpsc::Sender<()>>> =
    std::sync::Mutex::new(None);

/// 立即把桌面歌词窗口的位置尺寸存进设置表（逻辑像素 "x,y,w,h" 四元组）。
/// 几何里存的是"歌词区高度"：实际窗口顶部还有 40px 控制条预留区（前端
/// 常驻，不 hover 时全透明）——保存时减、打开时加，保证歌词区尺寸稳定
fn capture_dlyrics_geom(app: &AppHandle) -> Option<String> {
    const CTRL_STRIP: f64 = 40.0;
    let w = app.get_webview_window("desktop-lyrics")?;
    let scale = w.scale_factor().unwrap_or(1.0);
    let (pos, size) = (w.outer_position().ok()?, w.inner_size().ok()?);
    Some(format!(
        "{},{},{},{}",
        pos.x as f64 / scale,
        pos.y as f64 / scale + CTRL_STRIP,
        size.width as f64 / scale,
        ((size.height as f64 / scale) - CTRL_STRIP).max(70.0)
    ))
}

pub(crate) fn persist_dlyrics_geom(app: &AppHandle) {
    if let Some(geom) = capture_dlyrics_geom(app) {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        let _ = db::set_setting(&conn, "dlyrics_geom", &geom);
    }
}

/// 在 UI 事件循环线程（如 CloseRequested）调用：主线程只读取几何，落库异步丢给后台线程，
/// 避免 SQLite 锁竞争导致窗口无响应。
pub(crate) fn persist_dlyrics_geom_async(app: &AppHandle) {
    if let Some(geom) = capture_dlyrics_geom(app) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let st = app.state::<AppState>();
            let conn = st.db.lock();
            let _ = db::set_setting(&conn, "dlyrics_geom", &geom);
        });
    }
}

/// 防抖保存几何：窗口静止 400ms 后落一次盘。托盘退出（app.exit）不走
/// desktop_lyrics_close，拖动/缩放中即时落盘才能保证位置记忆不丢
pub(crate) fn schedule_persist_dlyrics_geom(app: &AppHandle) {
    let mut guard = DLYRICS_GEOM_TX.lock().unwrap();
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        *guard = Some(tx);
        let app = app.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(std::time::Duration::from_millis(400));
                // 静止窗口期内又动过：吞掉旧信号，按最后一次的位置保存
                while rx.try_recv().is_ok() {}
                persist_dlyrics_geom(&app);
            }
        });
    }
    let _ = guard.as_ref().unwrap().send(());
}

/// 打开桌面歌词窗口（透明、无边框、置顶、跳过任务栏）。
/// 已存在则恢复显示并解除锁定残留。窗口加载 desktop-lyrics.html（dev 下走 Vite 端口）。
#[tauri::command]
pub async fn desktop_lyrics_open(app: AppHandle) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        // 僵尸自愈：底层窗口可能已被 WM 销毁而对象仍挂在注册表（XWayland
        // 快速显隐下发生过）——show 会无声失败，歌词从此打不开。探测窗口
        // 基本属性失败即判死：强销毁清出注册表，走下方全新创建
        if w.outer_position().is_ok() {
            let _ = w.show();
            // re-show 后 WM 可能丢弃 always-on-top：按存的偏好重新断言
            //（真机/虚拟机 mutter 都出现过置顶丢失；读失败则保持创建默认）
            let want_top = {
                let st = app.state::<AppState>();
                let conn = st.db.lock();
                db::get_setting(&conn, "dlyrics_always_top")
            };
            let _ = w.set_always_on_top(want_top.as_deref() != Some("0"));
            // 重开必须解除锁定残留：锁定 = 鼠标穿透（set_ignore_cursor_events），
            // 只 show 不解锁的话得到的是一个永远点不着、也没有控制条的窗口
            //（歌词窗口自身的 locked 状态只认 dlyrics://lock 事件）
            let _ = w.set_ignore_cursor_events(false);
            let _ = app.emit("dlyrics://opened", serde_json::json!({ "locked": false }));
            let _ = app.emit("dlyrics://lock", serde_json::json!({ "locked": false }));
            app.state::<AppState>()
                .dlyrics_locked
                .store(false, std::sync::atomic::Ordering::SeqCst);
            // show 异步生效：稍等再刷托盘文字，否则 is_visible 读到旧值
            let app2 = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(300));
                crate::tray::update_dlyrics_tray(&app2);
            });
            return Ok(());
        }
        eprintln!("[dlyrics] 检测到僵尸窗口，销毁后重建");
        let _ = w.destroy();
        // 注销是异步的：稍等片刻避免立刻重建撞同名（放到阻塞池避免卡死 Tokio worker）
        let _ = super::blocking(|| {
            std::thread::sleep(std::time::Duration::from_millis(200));
            Ok::<_, String>(())
        })
        .await;
    }
    let url = {
        // dev：Vite 服务 desktop-lyrics.html；release：dist 内多页产物。
        // 虚拟机（main.rs 已禁用 WebKit 合成）时 WebView 能输出 alpha，
        // ?transparent=1 让前端切到"纯悬浮文字"形态（无实色黑底）
        let dev = cfg!(debug_assertions);
        let vm_transparent = cfg!(target_os = "linux")
            && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some();
        let suffix = if vm_transparent { "?transparent=1" } else { "" };
        if dev {
            format!("http://localhost:1420/desktop-lyrics.html{suffix}")
        } else {
            // tauri build 时 frontendDist 已包含 desktop-lyrics.html
            format!("desktop-lyrics.html{suffix}")
        }
    };
    let (w, h) = (800.0f64, 110.0f64);
    // 位置记忆：上次关闭时保存的 geometry（逻辑像素），无记录则默认主屏
    // 水平居中、垂直 82% 处（不挡任务栏）
    let default_pos = || {
        app.primary_monitor()
            .ok()
            .flatten()
            .map(|m| {
                let s = m.size();
                let sc = m.scale_factor();
                let (sw, sh) = (s.width as f64 / sc, s.height as f64 / sc);
                ((sw - w) / 2.0, sh * 0.82 - h / 2.0)
            })
            .unwrap_or((120.0, 640.0))
    };
    // "x,y,w,h" 四元组（逻辑像素）。
    // 注意：几何里存的是“歌词区高度”；实际窗口还要加上顶部 40px 的
    // 控制条预留区（前端常驻，不 hover 时全透明）——打开加、关闭减，
    // 保证歌词区始终是用户设定的高度，控制条不挤占歌词空间
    const CTRL_STRIP: f64 = 40.0;
    let saved = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        db::get_setting(&conn, "dlyrics_geom")
    };
    let (x, y, ww, hh) = saved
        .and_then(|s| {
            let p: Vec<f64> = s.split(',').filter_map(|v| v.parse().ok()).collect();
            (p.len() == 4).then_some((p[0], p[1], p[2], p[3]))
        })
        .map(|(x, y, ww, hh)| (x, y, ww.max(320.0), hh.max(70.0)))
        .unwrap_or_else(|| {
            let (x, y) = default_pos();
            (x, y, w, h)
        });
    let want_top = {
        let st = app.state::<AppState>();
        let conn = st.db.lock();
        db::get_setting(&conn, "dlyrics_always_top")
    }
    .as_deref()
        != Some("0");
    let mut builder =
        WebviewWindowBuilder::new(&app, "desktop-lyrics", WebviewUrl::App(url.into()))
            .title(crate::i18n::pick("桌面歌词", "Desktop Lyrics"))
            .inner_size(ww, hh + CTRL_STRIP)
            .position(x, (y - CTRL_STRIP).max(0.0))
            .decorations(false)
            .always_on_top(want_top)
            .skip_taskbar(true)
            .resizable(true)
            // 拖拽热区铺满全窗（data-tauri-drag-region）：可最大化窗口双击热区
            // 会被系统当成"双击标题栏"最大化，歌词条铺满全屏显然不是预期
            .maximizable(false)
            // 无最小尺寸可把窗口拖缩到 0：控制条与歌词全被压没
            .min_inner_size(360.0, 150.0)
            // 打开歌词不该从主窗口抢走键盘焦点（空格暂停等快捷键会失灵）
            .focused(false)
            .shadow(false);
    // Linux 真机：不透明窗口 + 前端实色底栏（透明在部分驱动栈上渲染为
    // 全黑/灰块）。虚拟机例外：合成已被禁用（Cairo 路径输出 alpha 正确），
    // 透明窗口实现真正的"悬浮文字"形态
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some() {
        builder = builder
            .transparent(true)
            .background_color(tauri::utils::config::Color(0, 0, 0, 0));
    }
    // Windows：透明窗口 + WebView2 alpha=0 背景（纯悬浮文字形态）
    #[cfg(windows)]
    {
        builder = builder
            .transparent(true)
            // WebView2 透明：alpha=0 的背景色是 Windows 下真正穿透的关键
            .background_color(tauri::utils::config::Color(0, 0, 0, 0))
            // 与主窗一致的低内存目标（Chromium 更积极回收工作集）；
            // 覆盖式参数需带上 wry 默认禁用的 Edge 附加功能
            .additional_browser_args(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --memory-usage-target-level=low",
            );
    }
    // macOS：WKWebView 的 drawsBackground 是私有 API，对应 tauri.conf.json
    // 的 macOSPrivateApi；不开这个透明窗口拿不到 alpha。上面的 Linux/Windows
    // 分支都不覆盖 macOS，这里单独开
    #[cfg(target_os = "macos")]
    {
        builder = builder.transparent(true);
    }
    let win = builder
        .build()
        .map_err(|e| {
            crate::i18n::pick(
                format!("创建桌面歌词窗口失败: {e}"),
                format!("Failed to create desktop lyrics window: {e}"),
            )
        })?;
    // Windows 11：关闭透明歌词窗口的 DWM 边框描边与圆角阴影，避免系统给透明浮窗叠一层外框/阴影
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        };
        let corner = DWMWCP_DONOTROUND;
        let _ = unsafe {
            DwmSetWindowAttribute(
                HWND(hwnd.0 as *mut _),
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&corner) as u32,
            )
        };
        let none = DWMWA_COLOR_NONE;
        let _ = unsafe {
            DwmSetWindowAttribute(
                HWND(hwnd.0 as *mut _),
                DWMWA_BORDER_COLOR,
                &none as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&none) as u32,
            )
        };
    }
    app.state::<AppState>()
        .dlyrics_locked
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("dlyrics://opened", serde_json::json!({ "locked": false }));
    crate::tray::update_dlyrics_tray(&app);
    Ok(())
}

/// 关闭桌面歌词窗口：
/// - Windows：直接销毁 WebView2 窗口（立刻回收第二渲染进程与 GPU 合成内存，杜绝关闭后内存不降），
///   并在主窗口处于托盘隐藏态时立即触发工作集裁剪；
/// - 非 Windows（Linux/macOS）：保留隐藏语义规避 GTK 异步销毁/重建竞态，并发送 dlyrics://closed 停掉 rAF。
#[tauri::command]
pub async fn desktop_lyrics_close(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        persist_dlyrics_geom(&app);
        #[cfg(windows)]
        {
            let _ = w.destroy();
        }
        #[cfg(not(windows))]
        {
            let _ = w.hide();
        }
    }
    app.state::<AppState>()
        .dlyrics_locked
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("dlyrics://closed", serde_json::json!({}));
    crate::tray::update_dlyrics_tray(&app);
    crate::webview_suspend::trim_if_main_hidden(&app);
    Ok(())
}

/// 主窗口或后端推送桌面歌词元数据/歌词行/颜色到 Rust 托管状态并转发至桌面歌词窗口。
/// 进度帧由 monitor 线程直接按引擎位置 250ms 推送（`dlyrics://pos`），
/// 即使主窗口隐藏并 TrySuspend 挂起，桌面歌词依然丝滑同步。
#[tauri::command]
pub fn dlyrics_set_state(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<(), String> {
    let merged = {
        let mut guard = state.dlyrics_state.lock();
        if let (Some(dst), Some(src)) = (guard.as_object_mut(), payload.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        } else {
            *guard = payload;
        }
        guard.clone()
    };
    if app.get_webview_window("desktop-lyrics").is_some() {
        let _ = app.emit_to("desktop-lyrics", "dlyrics://state", merged);
    }
    Ok(())
}

/// 桌面歌词窗口启动/恢复时主动拉取完整状态（歌词行 + 颜色 + 引擎实时播放进度），
/// 无需唤醒已挂起的主窗口即可立即渲染。
#[tauri::command]
pub fn dlyrics_get_state(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let mut out = state.dlyrics_state.lock().clone();
    let obj = out.as_object_mut();
    let eng = &state.engine;
    let snap = eng.snapshot();
    if let Some(m) = obj {
        if let Some(s) = snap {
            m.insert("pos".into(), json!(s.pos));
            m.insert(
                "dur".into(),
                json!(eng.dur_ms.load(std::sync::atomic::Ordering::Relaxed)),
            );
            m.insert("playing".into(), json!(s.state.playing));
            m.insert("speed".into(), json!(eng.speed()));
            if m.get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .is_empty()
            {
                m.insert("title".into(), json!(s.state.info.title));
                m.insert("artist".into(), json!(s.state.info.artist));
            }
        } else {
            m.insert("pos".into(), json!(0));
            m.insert("dur".into(), json!(0));
            m.insert("playing".into(), json!(false));
            m.insert("speed".into(), json!(eng.speed()));
        }
    }
    Ok(out)
}

/// 桌面歌词控制栏触发媒体控制（统一经 tray::media_control：
/// 主窗口挂起时 play/pause/toggle 直接由 Rust 引擎执行，零唤醒主 WebView）
#[tauri::command]
pub fn dlyrics_media_control(app: AppHandle, action: String) -> Result<(), String> {
    crate::tray::media_control(&app, &action, None);
    Ok(())
}

/// 解锁桌面歌词（锁定 = set_ignore_cursor_events，穿透后窗口收不到点击，
/// 由主窗口的全局快捷键/设置开关调此命令恢复交互）
#[tauri::command]
pub async fn desktop_lyrics_unlock(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("desktop-lyrics") {
        let _ = w.set_ignore_cursor_events(false);
    }
    app.state::<AppState>()
        .dlyrics_locked
        .store(false, std::sync::atomic::Ordering::SeqCst);
    crate::tray::update_dlyrics_tray(&app);
    Ok(())
}

/// 记录桌面歌词置顶偏好（前端 toggle 后调用；后端 re-show 时据此断言）
#[tauri::command]
pub async fn desktop_lyrics_set_always_top(
    state: State<'_, AppState>,
    on: bool,
) -> Result<(), String> {
    let conn = state.db.lock();
    let _ = db::set_setting(&conn, "dlyrics_always_top", if on { "1" } else { "0" });
    Ok(())
}

/// 桌面歌词窗口是否处于"开启"（显示中）。窗口本体常驻（关闭=隐藏），
/// 主窗口挂起期间校准"词"按钮状态以可见性为准
#[tauri::command]
pub async fn desktop_lyrics_is_open(app: AppHandle) -> Result<bool, String> {
    Ok(app
        .get_webview_window("desktop-lyrics")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false))
}

// ---------- 菜单栏歌词（Linux / GNOME 顶栏） ----------
//
// 应用把当前歌词行写入会话运行时目录的 JSON 文件，GNOME Shell 扩展
//（rustmusic-lyrics@lingyunstudio，随应用内置）轮询显示。与悬浮歌词
// 窗口相互独立，可以单独开启。

/// 菜单栏数据文件：$XDG_RUNTIME_DIR（tmpfs，登录周期自动清理）优先
#[cfg(target_os = "linux")]
fn menubar_file() -> Result<std::path::PathBuf, String> {
    if let Some(rt) = std::env::var_os("XDG_RUNTIME_DIR") {
        return Ok(std::path::PathBuf::from(rt).join("rustmusic-menubar.json"));
    }
    let home = std::env::var_os("HOME")
        .ok_or_else(|| crate::i18n::pick("无法定位运行时目录", "Failed to locate runtime directory"))?;
    Ok(std::path::PathBuf::from(home).join(".cache/rustmusic-menubar.json"))
}

/// 原子写入当前歌词行（rename 替换，扩展侧读不到半截 JSON）。
/// line 为空 = 清除显示；ts 供扩展判断应用是否仍在运行（15s 无更新隐藏）；
/// color 为用户自选顶栏文字色（空 = 主题默认），随每次写入携带
#[cfg(target_os = "linux")]
fn menubar_write_line(line: &str, color: &str) -> Result<(), String> {
    let path = menubar_file()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| {
            crate::i18n::pick(
                format!("创建运行时目录失败: {e}"),
                format!("Failed to create runtime directory: {e}"),
            )
        })?;
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = serde_json::json!({ "line": line, "ts": ts, "color": color });
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, payload.to_string()).map_err(|e| {
        crate::i18n::pick(
            format!("写入菜单栏歌词失败: {e}"),
            format!("Failed to write menu bar lyrics: {e}"),
        )
    })?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        crate::i18n::pick(
            format!("替换菜单栏歌词失败: {e}"),
            format!("Failed to replace menu bar lyrics: {e}"),
        )
    })
}

/// 前端在歌词行变化 / 心跳时调用；非 Linux 直接忽略
#[tauri::command]
pub async fn dlyrics_menubar_line(line: String, color: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        super::blocking(move || menubar_write_line(&line, color.as_deref().unwrap_or("")))
            .await?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (line, color);
    }
    Ok(())
}

/// 释放内置的 GNOME Shell 扩展到用户扩展目录并写入启用列表。
/// Wayland 下新装的扩展要注销重登一次才加载；返回给前端的提示文案说明这一点
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn menubar_extension_install() -> Result<String, String> {
    super::blocking(|| {
        const UUID: &str = "rustmusic-lyrics@lingyunstudio";
        let home = std::env::var_os("HOME")
            .ok_or_else(|| crate::i18n::pick("无法定位主目录", "Failed to locate home directory"))?;
        let dir = std::path::PathBuf::from(home)
            .join(".local/share/gnome-shell/extensions")
            .join(UUID);
        std::fs::create_dir_all(&dir).map_err(|e| {
            crate::i18n::pick(
                format!("创建扩展目录失败: {e}"),
                format!("Failed to create extension directory: {e}"),
            )
        })?;
        std::fs::write(
            dir.join("metadata.json"),
            include_str!("../../extensions/menubar-lyrics/metadata.json"),
        )
        .map_err(|e| {
            crate::i18n::pick(
                format!("写入扩展元数据失败: {e}"),
                format!("Failed to write extension metadata: {e}"),
            )
        })?;
        std::fs::write(
            dir.join("extension.js"),
            include_str!("../../extensions/menubar-lyrics/extension.js"),
        )
        .map_err(|e| {
            crate::i18n::pick(
                format!("写入扩展脚本失败: {e}"),
                format!("Failed to write extension script: {e}"),
            )
        })?;

        // 已启用则不再动 gsettings
        let get_out = std::process::Command::new("gsettings")
            .args(["get", "org.gnome.shell", "enabled-extensions"])
            .output()
            .map_err(|e| {
                crate::i18n::pick(
                    format!("读取 GNOME 扩展配置失败（需要 gsettings）: {e}"),
                    format!("Failed to read GNOME extension settings (requires gsettings): {e}"),
                )
            })?;
        let cur = String::from_utf8_lossy(&get_out.stdout).trim().to_string();
        if cur.contains(UUID) {
            return Ok(crate::i18n::pick(
                "扩展已安装并启用，顶栏未显示时请注销并重新登录一次",
                "Extension is installed and enabled. Log out and back in if it is not visible in the top bar.",
            )
            .into());
        }
        // gsettings 数组语法：空列表 "@as []"，非空 "['a', 'b']"
        let new_val = if cur.is_empty() || cur == "@as []" {
            format!("@as ['{UUID}']")
        } else if let Some(stripped) = cur.strip_suffix(']') {
            format!("{stripped}, '{UUID}']")
        } else {
            return Err(crate::i18n::pick(
                format!("GNOME 扩展配置格式异常: {cur}"),
                format!("Unexpected GNOME extension config format: {cur}"),
            ));
        };
        let set_out = std::process::Command::new("gsettings")
            .args(["set", "org.gnome.shell", "enabled-extensions", &new_val])
            .output()
            .map_err(|e| {
                crate::i18n::pick(
                    format!("写入 GNOME 扩展配置失败: {e}"),
                    format!("Failed to write GNOME extension settings: {e}"),
                )
            })?;
        if !set_out.status.success() {
            let stderr = String::from_utf8_lossy(&set_out.stderr).trim().to_string();
            return Err(crate::i18n::pick(
                format!("写入 GNOME 扩展配置失败: {stderr}"),
                format!("Failed to write GNOME extension settings: {stderr}"),
            ));
        }
        Ok(crate::i18n::pick(
            "已安装并启用。注销并重新登录一次后，顶栏会出现歌词（GNOME 加载新扩展需要重启 Shell）",
            "Installed and enabled. Log out and back in to show lyrics in the top bar (GNOME Shell restart required).",
        )
        .into())
    })
    .await
}

/// 非 Linux 无 GNOME 顶栏：占位实现（main.rs 的命令注册表是全平台共用的）；
/// 前端入口仅在 Linux 显示，正常不会调用到这里
#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn menubar_extension_install() -> Result<String, String> {
    Err(crate::i18n::pick(
        "菜单栏歌词仅支持 Linux（GNOME 顶栏）",
        "Menu bar lyrics are only supported on Linux (GNOME Top Bar)",
    )
    .into())
}

// ---------- 任务栏歌词（Windows，托盘折叠图标左侧） ----------
//
// 与菜单栏歌词共用前端状态帧管线：行变化才 IPC。Rust 侧维护一个嵌入
// 任务栏的原生图层窗口（taskbar_lyric 模块），托盘图标增减时自动跟随，
// 应用退出即销毁，因此无需菜单栏方案的心跳/过期协议。

/// 前端在歌词行变化时调用；非 Windows 静默忽略（命令注册表全平台共用）
#[tauri::command]
pub async fn dlyrics_taskbar_line(line: String, color: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::push_line(line, color);
    #[cfg(not(windows))]
    {
        let _ = (line, color);
    }
    Ok(())
}

/// 开关任务栏歌词窗口。任务栏仅 Windows 存在（前端入口仅 Windows 显示，
/// 其它平台正常不会调用到这里）
#[tauri::command]
pub async fn taskbar_lyrics_set_enabled(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::set_enabled(on);
    #[cfg(not(windows))]
    {
        let _ = on;
        return Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into());
    }
    #[cfg(windows)]
    {
        Ok(())
    }
}

/// 可选显示器列表（含主屏标记与是否有任务栏），设置界面用于显示器选择
#[tauri::command]
pub async fn taskbar_lyrics_list_displays(
) -> Result<Vec<crate::taskbar_lyric::DisplayInfo>, String> {
    #[cfg(windows)]
    {
        return super::blocking(|| Ok(crate::taskbar_lyric::list_displays())).await;
    }
    #[cfg(not(windows))]
    {
        Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into())
    }
}

/// 任务栏歌词显示在哪些任务栏上（"all" = 全部显示器，其它 = 显示器设备名）
#[tauri::command]
pub async fn taskbar_lyrics_set_display(display: String) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::set_display(display);
    #[cfg(not(windows))]
    {
        let _ = display;
        return Err(crate::i18n::pick(
            "任务栏歌词仅支持 Windows",
            "Taskbar lyrics are only supported on Windows",
        )
        .into());
    }
    #[cfg(windows)]
    {
        Ok(())
    }
}

/// 整包推送同步歌词行（歌词加载/切歌时一次；空 = 无同步歌词用 ♪ 标题回落）。
/// 挂起期间前端停摆，行推进由 monitor 线程按引擎位置驱动，不依赖前端逐行推送
#[tauri::command]
pub async fn dlyrics_taskbar_set_lines(
    lines: Vec<crate::taskbar_lyric::TaskbarLine>,
) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::set_lines(
        lines
            .into_iter()
            .map(|l| (l.time_ms, l.text))
            .collect(),
    );
    #[cfg(not(windows))]
    {
        let _ = lines;
    }
    Ok(())
}

/// 任务栏歌词颜色变更（设置页取色时）
#[tauri::command]
pub async fn dlyrics_taskbar_color(color: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    crate::taskbar_lyric::set_color(color);
    #[cfg(not(windows))]
    {
        let _ = color;
    }
    Ok(())
}

/// 用系统默认浏览器打开链接（release notes 内的跳转用）。
/// Windows 走 explorer 而不是 `cmd /C start`：URL 未加引号时 cmd 会把 & | ^
/// 当命令分隔符执行（含查询串的链接直接命令注入），explorer 按单个参数透传；
/// Linux 走 xdg-open，macOS 走 open（浏览器打开是副作用，URL 本身不进 shell 求值）
#[tauri::command]
pub async fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(crate::i18n::pick("不支持的链接", "Unsupported link").into());
    }
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(&url)
        .spawn()
        .map_err(|e| format!("{}：{e}", crate::i18n::pick("打开链接失败", "Failed to open link")))?;
    Ok(())
}
