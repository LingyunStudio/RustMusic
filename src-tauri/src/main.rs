#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bilibili;
mod commands;
mod compact;
mod cover;
mod credentials;
mod db;
mod desktop_lyrics;
mod engine;
mod eq;
mod fs_util;
mod fx;
mod global_hotkey;
mod i18n;
mod kugou;
mod library;
mod lyrics;
mod media_control;
mod models;
mod monitor;
mod navidrome;
mod net;
mod netease;
mod portable;
mod provider_auth;
mod qq;
mod qrc;
#[cfg(test)]
mod quality_audit;
mod recognize;
mod single_instance;
mod smtc;
mod streaming;
mod symdec;
#[cfg(windows)]
mod taskbar_lyric;
#[cfg(not(windows))]
#[path = "taskbar_lyric_stub.rs"]
mod taskbar_lyric;
mod tray;
mod updater;
#[cfg(windows)]
mod wasapi_out;
#[cfg(not(windows))]
#[path = "wasapi_out_stub.rs"]
mod wasapi_out;
mod webview_suspend;
mod window_geom;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;
use tauri::{Emitter, Manager};

use monitor::{device_watcher, monitor};
use tray::setup_tray;
use webview_suspend::{resume_main_webview, suspend_main_webview};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    /// 音频引擎句柄。Engine 内部以细粒度 RwLock / 原子量管理状态（sink、进度等），
    /// 命令层克隆 Arc 后在锁外调用——不存在全局串行点
    pub engine: Arc<engine::Engine>,
    pub app_data: std::path::PathBuf,
    /// 主窗口 WebView 是否处于挂起状态（托盘隐藏时 TrySuspend 回收渲染内存）
    pub webview_suspended: AtomicBool,
    /// 最近一次扫描进度快照（挂起期间 scan://progress 事件会丢，恢复后补发）
    pub scan_last: Mutex<serde_json::Value>,
    /// 桌面歌词是否处于鼠标穿透锁定状态
    pub dlyrics_locked: AtomicBool,
    /// 关闭主窗口行为缓存（true = 最小化到托盘，false = 直接退出）：
    /// 避免 `WindowEvent::CloseRequested` 在 UI 主线程上锁 SQLite
    pub close_to_tray: AtomicBool,
    /// 睡眠定时截止时间戳（UTC 毫秒，0 = 未开启）；由 monitor 线程直接触发停播
    pub sleep_deadline_ms: AtomicU64,
    /// 桌面歌词托管状态（歌词行/标题/颜色/偏移），由 Rust 持有并在主窗挂起期间持续驱动桌面歌词
    pub dlyrics_state: Mutex<serde_json::Value>,
    /// 后台曲库变更版本号（扫描结束/下载入库时自增），主窗恢复按需刷新曲库
    pub library_rev: AtomicU64,
    /// 在线“最近播放”版本号（在线起播入库时自增），主窗恢复按需刷新
    pub recent_rev: AtomicU64,
    /// 主窗挂起期间需要前端处理的确定性事件队列（消除 180ms/400ms 固定延迟竞态）
    pub pending_wake_events: Mutex<Vec<(String, serde_json::Value)>>,
}

impl AppState {
    /// 解析当前生效的缓存根目录（优先使用用户在设置中指定的 `cache_dir`，否则回落 `app_data`）。
    pub fn cache_root(&self) -> std::path::PathBuf {
        let custom = {
            let conn = self.db.lock();
            db::get_setting(&conn, "cache_dir").filter(|s| !s.trim().is_empty())
        };
        match custom {
            Some(dir) => std::path::PathBuf::from(dir),
            None => self.app_data.clone(),
        }
    }
}

/// 是否运行在虚拟机里（VMware/VirtualBox/QEMU/Hyper-V 等常见厂商）。
/// 虚拟机的软渲染栈 GPU 合成不可用，WebView 透明需要退到 Cairo 路径
#[cfg(target_os = "linux")]
fn is_virtual_machine() -> bool {
    let vendor = std::fs::read_to_string("/sys/class/dmi/id/sys_vendor")
        .map(|s| s.to_lowercase())
        .unwrap_or_default();
    [
        "vmware",
        "innotek",
        "oracle",
        "qemu",
        "microsoft corporation",
        "xen",
    ]
    .iter()
    .any(|v| vendor.contains(v))
}

fn main() {
    // 单实例检查放在最早期：已有实例运行时直接唤醒它并退出，
    // 不拉起 WebView / 数据库 / 音频引擎，彻底避免多开与窗口闪烁
    let Some(instance_guard) = single_instance::InstanceGuard::acquire() else {
        return;
    };

    // 必须在创建第一个 WebView 前指定用户配置目录。
    #[cfg(windows)]
    if let Err(error) = portable::prepare() {
        use windows::core::{w, HSTRING};
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};
        let message = HSTRING::from(format!(
            "无法打开数据目录，请将便携版解压到可写文件夹。\nPlease extract the portable version to a writable folder.\n\n{error}"
        ));
        unsafe { MessageBoxW(None, &message, w!("RustMusic"), MB_ICONERROR) };
        return;
    }

    // WebKitGTK 2.4x 默认的 DMABUF 渲染器在虚拟机（vmwgfx）等无 DMA-BUF
    // 支持的显卡驱动上整窗黑屏（界面与音频均正常，仅画面不绘制）。
    // 未显式设置时禁用它，回退旧渲染路径；真机有 DMABUF 支持时两种路径
    // 行为一致，无副作用。仅 Linux 生效，不影响 Windows
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        // 虚拟机 GPU 合成不可用：禁用合成走 Cairo 路径后 WebView 才能输出
        // alpha，桌面歌词的"纯悬浮文字"形态（无实色黑底）依赖这一点
        if is_virtual_machine() && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
        // Wayland 会话改走 XWayland：Wayland 协议禁止应用自我置顶，GTK 的
        // set_keep_above 是无操作，桌面歌词的置顶静默失效；X11 语义下置顶
        // 与鼠标穿透都可用（XWayland 由 GNOME/KDE 等常规 Wayland 会话提供）。
        // 必须在 GTK 初始化前设置。GNOME 会话会全局导出 GDK_BACKEND=wayland
        //（会话默认而非用户选择），同样覆盖；用户显式指定的其它后端优先。
        // 无 XWayland（无 DISPLAY）时不干预，仍走原生 Wayland
        if std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var_os("DISPLAY").is_some() {
            match std::env::var("GDK_BACKEND") {
                Ok(v) if !v.is_empty() && !v.contains("wayland") => {}
                _ => std::env::set_var("GDK_BACKEND", "x11"),
            }
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            // 主窗口点关闭：按用户设置决定隐藏到托盘（默认）或退出应用。
            // 只拦主窗口——桌面歌词窗口的关闭是正常功能（先存几何再关），
            // 退出路径（托盘退出）走的 app.exit，不触发 CloseRequested。
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Moved(_) => {
                        window_geom::schedule_persist_main_geom(window.app_handle());
                    }
                    tauri::WindowEvent::Resized(_) => {
                        window_geom::sync_main_window_corners(window, false);
                        window_geom::schedule_persist_main_geom(window.app_handle());
                    }
                    // 窗口焦点变化：多屏切到副屏操作时强制保持全屏/最大化窗口直角；
                    // 获得焦点时若仍挂起（外部 ShowWindow 等绕过托盘的显示路径），恢复 WebView 并补发状态
                    tauri::WindowEvent::Focused(focused) => {
                        window_geom::sync_main_window_corners(window, true);
                        // 隐藏时 WebView2 也可能回送一次焦点事件，不能因此解挂托盘主窗。
                        if *focused && window.is_visible().unwrap_or(false) {
                            let app = window.app_handle();
                            let suspended = app
                                .state::<AppState>()
                                .webview_suspended
                                .load(Ordering::SeqCst);
                            if suspended {
                                resume_main_webview(app, true);
                            }
                        }
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let app = window.app_handle();
                        let close_to_tray = app
                            .state::<AppState>()
                            .close_to_tray
                            .load(Ordering::Relaxed);
                        if close_to_tray {
                            window_geom::persist_main_geom_async(app);
                            api.prevent_close();
                            let _ = window.hide();
                            // 隐藏到托盘：挂起 WebView 回收渲染内存（音频不受影响）
                            suspend_main_webview(window.app_handle());
                        } else {
                            // 真正退出前同步落盘当前主窗/迷你窗及桌面歌词几何，避免异步任务未写完即被 exit 终止
                            window_geom::persist_current_geom_sync(app);
                            desktop_lyrics::persist_dlyrics_geom(app);
                            // exit：显式退出——托盘图标存在时默认关闭可能仅移除窗口，
                            // 进程会以无窗口状态残留在托盘
                            api.prevent_close();
                            app.exit(0);
                        }
                    }
                    _ => {}
                }
            } else if window.label() == "compact" {
                match event {
                    tauri::WindowEvent::Focused(false) => compact::dismiss(window.app_handle()),
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        compact::dismiss(window.app_handle());
                    }
                    _ => {}
                }
            } else if window.label() == "desktop-lyrics" {
                match event {
                    // 拖动/缩放即时（防抖）落盘：托盘退出（app.exit）不走
                    // desktop_lyrics_close，不在这里存的话位置记忆会丢
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                        desktop_lyrics::schedule_persist_dlyrics_geom(window.app_handle());
                    }
                    // 系统途径关闭（Alt+F4 等）：统一采用 hide（与 desktop_lyrics::close 一致），
                    // 避免 Windows 上异步 destroy 与托盘文案刷新/连按重开竞态；主窗隐藏时仍裁剪工作集。
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let app = window.app_handle();
                        desktop_lyrics::persist_dlyrics_geom_async(app);
                        app.state::<AppState>()
                            .dlyrics_locked
                            .store(false, Ordering::SeqCst);
                        let _ = window.hide();
                        let _ = app.emit("dlyrics://closed", serde_json::json!({}));
                        tray::update_dlyrics_tray(app);
                        webview_suspend::trim_if_main_hidden(app);
                    }
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            // Linux：部分窗口管理器（KWin 等）对启动期映射的窗口按"启动时最小化"
            // 处理（焦窃取防护）；配置里窗口 visible=false，setup 完成后显式
            // 显示并聚焦，确保启动即可见
            #[cfg(target_os = "linux")]
            {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            }
            let app_data = if let Some(dir) = portable::data_dir() {
                // 便携目录不在默认的 $APPDATA 范围内，只放行界面使用的图片。
                for subdir in ["covers", "skins"] {
                    handle
                        .asset_protocol_scope()
                        .allow_directory(dir.join(subdir), true)?;
                }
                dir.to_path_buf()
            } else {
                handle.path().app_data_dir().map_err(|e| e.to_string())?
            };
            std::fs::create_dir_all(app_data.join("covers")).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(app_data.join("downloads")).map_err(|e| e.to_string())?;

            // 旧库存量封面补 160px 列表缩略图（后台线程，不阻塞启动）
            library::migrate_cover_thumbs(&app_data);

            let conn = db::init(&app_data.join("library.db"))?;
            // 恢复上次记忆的主窗口位置与尺寸（含多屏边界校验）
            window_geom::restore_main_geom(&handle, &conn);
            // 无框窗口关掉 DWM 边框后 Win11 会失去圆角：在恢复窗口几何后再按
            // 浮窗=圆角、最大化/全屏=直角初始化，并去掉系统强调色描边
            if let Some(main) = app.get_webview_window("main") {
                window_geom::init_main_window_chrome(&main);
            }

            // 存量明文凭据迁移：settings 表 → 系统凭据管理器（成功即清库内残留）
            credentials::migrate_legacy(&conn);

            // QQ 设备指纹持久化（issue#8-5）：guid 每次重启随机会让服务端风控
            // 视角下的会话环境频繁变化，加速 musickey 失效；改为首次生成后落库复用
            qq::init_guid(&conn);

            // 读取用户设置
            let volume: f32 = db::get_setting(&conn, "volume")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0.8);
            let speed: f32 = db::get_setting(&conn, "speed")
                .and_then(|v| v.parse().ok())
                .unwrap_or(1.0);
            let eq_gains: [f32; 10] = db::get_setting(&conn, "eq_gains")
                .and_then(|s| serde_json::from_str::<Vec<f32>>(&s).ok())
                .and_then(|v| {
                    let mut a = [0f32; 10];
                    if v.len() == 10 {
                        a.copy_from_slice(&v);
                        Some(a)
                    } else {
                        None
                    }
                })
                .unwrap_or([0.0; 10]);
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
            let eq = Arc::new(eq::EqShared::new(eq_gains, eq_enabled));
            eq.set_preamp(eq_preamp);
            eq.set_anti_clip(eq_anti_clip);
            eq.set_replay_gain_enabled(replay_gain);
            eq.set_pitch_preserve(pitch_preserve);
            i18n::init_from_db(&conn);
            net::init_from_db(&conn);

            let smtc_tx = smtc::spawn(handle.clone());
            let cache_limit: u64 = db::get_setting(&conn, "cache_limit")
                .and_then(|v| v.parse().ok())
                // 默认 2GB：无损音质单曲可达几十 MB，无上限会无限膨胀
                .unwrap_or(2 * 1024 * 1024 * 1024);
            let cache_root = db::get_setting(&conn, "cache_dir")
                .filter(|s| !s.trim().is_empty())
                .map(std::path::PathBuf::from)
                .filter(|p| std::fs::create_dir_all(p).is_ok())
                .unwrap_or_else(|| app_data.clone());
            let _ = std::fs::create_dir_all(cache_root.join("cover-cache"));
            // 自定义缓存目录时放行 cover-cache 的 asset:// 协议读取权限
            let _ = handle
                .asset_protocol_scope()
                .allow_directory(cache_root.join("cover-cache"), true);
            let output_device_pref =
                db::get_setting(&conn, "output_device").filter(|s| !s.is_empty());
            let close_to_tray = db::get_setting(&conn, "close_action").as_deref() != Some("exit");
            let eng = engine::Engine::new(
                handle.clone(),
                &cache_root,
                volume,
                speed,
                eq,
                cache_limit,
                smtc_tx,
                output_device_pref,
            )?;
            let eng = Arc::new(eng);

            // 恢复 WASAPI 独占模式设置（默认关闭）。独占仅 Windows：
            // 其它平台恒为关（数据库设置值不改，迁回 Windows 仍生效），
            // 避免旧库带 true 时每首歌都触发一次"独占不可用"回退提示
            #[cfg(windows)]
            let excl_pref = db::get_setting(&conn, "wasapi_exclusive").as_deref() == Some("true");
            #[cfg(not(windows))]
            let excl_pref = false;
            eng.set_exclusive_enabled(excl_pref);

            app.manage(AppState {
                db: Mutex::new(conn),
                engine: eng,
                app_data: app_data.clone(),
                webview_suspended: AtomicBool::new(false),
                scan_last: Mutex::new(
                    serde_json::json!({ "active": false, "done": 0, "total": 0 }),
                ),
                dlyrics_locked: AtomicBool::new(false),
                close_to_tray: AtomicBool::new(close_to_tray),
                sleep_deadline_ms: AtomicU64::new(0),
                dlyrics_state: Mutex::new(serde_json::json!({})),
                library_rev: AtomicU64::new(0),
                recent_rev: AtomicU64::new(0),
                pending_wake_events: Mutex::new(Vec::new()),
            });

            #[cfg(windows)]
            {
                taskbar_lyric::spawn(handle.clone());
                if let Some(main) = app.get_webview_window("main") {
                    taskbar_lyric::peek::attach(&main);
                }
            }
            let mhandle = handle.clone();
            std::thread::spawn(move || monitor(mhandle));

            let dwhandle = handle.clone();
            std::thread::spawn(move || device_watcher(dwhandle));

            // QQ 音乐登录态后台保活：musickey 服务端寿命仅约 72h，常驻托盘期间
            // 定期检查并在过半后用 refresh_key/refresh_token 静默换新
            provider_auth::spawn_qq_keepalive(handle.clone());

            // 后台补回旧版漏读或误解码的本地标签，包括单独拖入的曲目。
            library::migrate_local_tags(handle.clone());
            // 监控目录实时变更自动监听：外部拷入/删除音频或 .lrc 歌词自动增量入库
            library::spawn_folder_watcher(handle.clone());

            // 系统级全局快捷键（Windows 原生 RegisterHotKey 线程，后台托盘期间可用）
            global_hotkey::init(handle.clone());

            setup_tray(&handle)?;

            // AppState 与主窗口均已就绪，开启单实例唤醒监听并把守卫交给 Tauri 托管至进程退出
            let wake_handle = handle.clone();
            instance_guard.start_watcher(move || {
                webview_suspend::show_main(&wake_handle);
            });
            app.manage(instance_guard);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_tracks,
            commands::list_folders,
            commands::add_folder,
            commands::remove_folder,
            commands::rescan,
            commands::open_folder,
            commands::list_output_devices,
            commands::set_output_device,
            commands::drop_paths,
            commands::get_lyrics,
            commands::search_local_lyric_candidates,
            commands::apply_local_lyric_candidate,
            commands::clear_local_lyric_match,
            commands::export_local_lyric,
            commands::like_track,
            commands::like_tracks,
            commands::delete_track,
            commands::delete_tracks,
            commands::update_track_tags,
            commands::global_hotkeys_get,
            commands::global_hotkeys_set,
            commands::list_playlists,
            commands::get_playlist_entries,
            commands::create_playlist,
            commands::save_queue_playlist,
            commands::delete_playlist,
            commands::delete_playlists,
            commands::rename_playlist,
            commands::reorder_playlists,
            commands::asset_scope_allow,
            commands::prepare_skin_image,
            commands::remove_skin_image,
            commands::navidrome_save,
            commands::navidrome_connect,
            commands::navidrome_forget,
            commands::navidrome_search,
            commands::navidrome_albums,
            commands::navidrome_album_songs,
            commands::navidrome_all_songs,
            commands::navidrome_play,
            commands::navidrome_lyric,
            commands::set_language,
            commands::sync_system_lang,
            commands::kugou_search,
            commands::kugou_search_suggest,
            commands::kugou_search_typed,
            commands::kugou_singer_tracks,
            commands::kugou_album_tracks,
            commands::kugou_play,
            commands::kugou_lyric,
            commands::kugou_qr_create,
            commands::kugou_qr_check,
            commands::kugou_status,
            commands::kugou_logout,
            commands::kugou_toplists,
            commands::kugou_toplist_tracks,
            commands::kugou_random_playlist,
            commands::kugou_playlist_tracks,
            commands::kugou_user_playlists,
            commands::kugou_import_playlist,
            commands::add_to_playlist,
            commands::add_tracks_to_playlist,
            commands::export_playlist_m3u,
            commands::import_playlist_m3u,
            commands::remove_from_playlist,
            commands::list_sources,
            commands::add_source,
            commands::delete_source,
            commands::play_track,
            commands::bilibili_add,
            commands::bilibili_play,
            commands::bilibili_qr_create,
            commands::bilibili_qr_check,
            commands::bilibili_status,
            commands::bilibili_logout,
            commands::bilibili_lyric,
            commands::bilibili_space,
            commands::bilibili_space_more,
            commands::bilibili_space_collection,
            commands::bilibili_space_collection_more,
            commands::bilibili_fav_folders,
            commands::bilibili_fav_list,
            commands::bilibili_video_info,
            commands::bilibili_search,
            commands::play_source,
            commands::netease_search,
            commands::netease_search_suggest,
            commands::netease_search_typed,
            commands::netease_artist_tracks,
            commands::netease_album_tracks,
            commands::netease_playlist_tracks,
            commands::netease_play,
            commands::netease_status,
            commands::netease_qr_create,
            commands::netease_qr_check,
            commands::netease_lyric,
            commands::netease_like_list,
            commands::netease_like,
            commands::netease_logout,
            commands::qq_search,
            commands::qq_search_suggest,
            commands::qq_search_typed,
            commands::qq_singer_tracks,
            commands::qq_album_tracks,
            commands::qq_playlist_tracks,
            commands::recognize_start,
            commands::recognize_stop,
            commands::qq_play,
            commands::qq_lyric,
            commands::qq_qr_create,
            commands::qq_qr_check,
            commands::qq_wx_qr_create,
            commands::qq_wx_qr_check,
            commands::qq_status,
            commands::qq_logout,
            commands::like_online,
            commands::download_online,
            commands::prepare_playlist_download_dir,
            commands::cleanup_empty_download_subdir,
            commands::downloaded_online_list,
            commands::liked_online_list,
            commands::recent_online_list,
            commands::save_dir_get,
            commands::save_dir_set,
            commands::add_online_to_playlist,
            commands::add_online_tracks_to_playlist,
            commands::remove_playlist_entry,
            commands::remove_playlist_entries,
            commands::save_manual_order,
            commands::get_manual_order,
            commands::reorder_playlist,
            commands::netease_user_playlists,
            commands::netease_import_playlist,
            commands::qq_user_playlists,
            commands::qq_import_playlist,
            commands::qq_toplists,
            commands::qq_toplist_tracks,
            commands::qq_random_playlist,
            commands::netease_toplists,
            commands::netease_toplist_tracks,
            commands::netease_random_playlist,
            commands::netease_daily_recommend,
            commands::netease_personal_fm,
            commands::set_wasapi_exclusive,
            commands::set_play_quality,
            commands::set_close_action,
            commands::set_proxy_config,
            commands::test_proxy_config,
            commands::extract_cover_palette,
            commands::fetch_cover,
            commands::enter_mini_mode,
            commands::exit_mini_mode,
            commands::set_fullscreen,
            commands::trim_memory,
            commands::main_paint_ready,
            commands::drain_wake_events,
            commands::desktop_lyrics_set_always_top,
            commands::desktop_lyrics_start_drag,
            commands::dlyrics_menubar_line,
            commands::menubar_extension_install,
            commands::engine_preload_next,
            commands::taskbar_thumbnail_preview,
            commands::taskbar_transport,
            commands::taskbar_lyrics_set_enabled,
            commands::taskbar_lyrics_list_displays,
            commands::taskbar_lyrics_set_display,
            commands::taskbar_lyrics_set_align,
            commands::dlyrics_taskbar_color,
            commands::play_pause,
            commands::get_play_state,
            commands::pause,
            commands::resume,
            commands::stop,
            commands::seek,
            commands::set_volume,
            commands::set_volume_live,
            commands::fx_set_enabled,
            commands::sleep_timer_set,
            commands::set_speed,
            commands::set_eq,
            commands::set_audio_dsp,
            commands::get_settings,
            commands::clear_cache,
            commands::cache_stats,
            commands::get_cache_dir,
            commands::set_cache_dir,
            commands::set_cache_limit,
            commands::get_app_info,
            commands::desktop_lyrics_open,
            commands::desktop_lyrics_close,
            commands::desktop_lyrics_unlock,
            commands::desktop_lyrics_is_open,
            commands::dlyrics_set_state,
            commands::dlyrics_get_state,
            commands::dlyrics_media_control,
            commands::get_scan_state,
            commands::auto_check_update,
            commands::check_update,
            commands::download_update,
            commands::cancel_update_download,
            commands::install_update,
            commands::set_auto_update,
            commands::open_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                // macOS 关闭窗口是隐藏（关闭行为=托盘）；Dock 图标始终存在，
                // 点它就应当把隐藏的主窗口唤回来，否则只能从菜单栏托盘菜单进入
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { .. } => {
                    if !app
                        .get_webview_window("main")
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false)
                    {
                        webview_suspend::show_main(app);
                    }
                }
                tauri::RunEvent::Exit => {
                    if let Some(guard) = app.try_state::<single_instance::InstanceGuard>() {
                        guard.cleanup();
                    }
                }
                _ => {}
            }
        });
}
