//! 主窗口 WebView 的挂起/恢复（WebView2 TrySuspend）：托盘隐藏时冻结渲染进程回收内存。
//! 音频由后端 rodio 播放，不依赖 WebView，挂起不影响播放。
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// 延迟重挂起代次：每次唤醒或收到新后台事件自增，旧定时线程到期直接作废
static RESUSPEND_GEN: AtomicU64 = AtomicU64::new(0);
/// 显示/唤醒代次：每次 show_main 或 suspend_main_webview 自增，作废旧兜底显窗线程
static WAKE_GEN: AtomicU64 = AtomicU64::new(0);
/// 主窗口 WebView 恢复后是否已完成首两帧合成（前端 main_paint_ready 确认；非 Windows 恒为 true）
static MAIN_PAINT_READY: AtomicBool = AtomicBool::new(true);
/// 是否有正在等待首帧就绪即显窗的显示请求
static MAIN_REVEAL_WANTED: AtomicBool = AtomicBool::new(false);
/// 本次显窗唤醒是否尚未补发 webview://resumed 与 resync_ui
static MAIN_RESYNC_PENDING: AtomicBool = AtomicBool::new(false);
/// 唤醒通知代次：防止多次快速唤醒叠加重复补发 webview://resumed
// 在 JS 排空队列前，新按键不能绕过已排队的事件。
pub(crate) static RESUMING: AtomicBool = AtomicBool::new(false);
static WAKE_NOTIFY_GEN: AtomicU64 = AtomicU64::new(0);

/// 往挂起唤醒事件队列追加事件：同类型 `player://ended` 连续去重，总容量上限 32 条防堆积。
pub(crate) fn enqueue_wake_event(
    queue: &mut Vec<(String, serde_json::Value)>,
    event: String,
    payload: serde_json::Value,
) {
    if event == "player://ended" && queue.last().map(|(e, _)| e.as_str()) == Some("player://ended")
    {
        return;
    }
    if queue.len() >= 32 {
        queue.remove(0);
    }
    queue.push((event, payload));
}

fn emit_resumed(app: &AppHandle, force_visible: bool) {
    let (library_rev, recent_rev) = if let Some(st) = app.try_state::<AppState>() {
        st.engine.resync_ui();
        (
            st.library_rev.load(Ordering::Relaxed),
            st.recent_rev.load(Ordering::Relaxed),
        )
    } else {
        (0, 0)
    };
    let visible = force_visible
        || app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
    let _ = app.emit_to(
        "main",
        "webview://resumed",
        serde_json::json!({
            "visible": visible,
            "volume": app.state::<AppState>().engine.volume(),
            "locked": app.state::<AppState>().dlyrics_locked.load(Ordering::SeqCst),
            "libraryRev": library_rev,
            "recentRev": recent_rev,
        }),
    );
}

fn reveal_main_on_ui_thread(app: &AppHandle) {
    let app2 = app.clone();
    // 在主 UI 线程顺序执行 unminimize → show → set_focus：
    // tao 在 Windows 上对 show/unminimize 走异步投递，而 set_focus 同步读取
    // WindowFlags::VISIBLE/MINIMIZED；若从后台线程依次调用，set_focus 会读到
    // 过期的隐藏/最小化标记并静默跳过置前。放回主线程后三步同步顺序生效。
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = app2.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

/// 托盘左键按下（Down）时提前唤醒已挂起的主窗口 WebView，把 Resume 与首两帧绘制
/// 重叠到按下→松开的 ~60~100ms 窗口内，松手触发 show_main 时实现近似秒开；
/// 若用户拖走取消点击（未触发 Up），空闲后自动重新挂起回收内存。
pub(crate) fn prewarm_main_webview(app: &AppHandle) {
    #[cfg(windows)]
    {
        let suspended = app
            .try_state::<AppState>()
            .map(|st| st.webview_suspended.load(Ordering::SeqCst))
            .unwrap_or(false);
        if !suspended {
            return;
        }
        MAIN_REVEAL_WANTED.store(false, Ordering::SeqCst);
        MAIN_PAINT_READY.store(false, Ordering::SeqCst);
        resume_main_webview_inner(app, false, true);
        schedule_resuspend(app);
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// 前端 visibilitychange(!hidden) 后经双 rAF 确认首帧合成完成：
/// 若此时已有待显窗请求，立刻置前显示并补发状态，无需死等超时。
pub(crate) fn notify_main_paint_ready(app: &AppHandle) {
    MAIN_PAINT_READY.store(true, Ordering::SeqCst);
    let revealed = MAIN_REVEAL_WANTED.swap(false, Ordering::SeqCst);
    if revealed {
        reveal_main_on_ui_thread(app);
    }
    let need_resync = MAIN_RESYNC_PENDING.swap(false, Ordering::SeqCst);
    if need_resync || RESUMING.load(Ordering::SeqCst) {
        emit_resumed(app, revealed || need_resync);
    }
}

pub(crate) fn show_main(app: &AppHandle) {
    RESUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    let wake_gen = WAKE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let was_suspended = app
        .try_state::<AppState>()
        .map(|st| st.webview_suspended.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !was_suspended && MAIN_PAINT_READY.load(Ordering::SeqCst) {
        MAIN_REVEAL_WANTED.store(false, Ordering::SeqCst);
        MAIN_RESYNC_PENDING.store(false, Ordering::SeqCst);
        reveal_main_on_ui_thread(app);
        // 即使主窗未进入 TrySuspend（或已在按下预热阶段画完首帧，或非 Windows 平台），
        // 也通知前端同步桌面歌词开关与播放状态，避免按钮状态滞后
        emit_resumed(app, true);
        return;
    }
    // 先恢复 WebView（Resume + SetIsVisible(true)），待前端首两帧合成完成后即刻显示窗口：
    // 过渡帧发生在窗口不可见期间，消除毛玻璃/合成器闪屏；同时保留短超时兜底，
    // 即使极慢机器或极端竞态下未收到双 rAF 回执也不会延迟过久。
    MAIN_RESYNC_PENDING.store(true, Ordering::SeqCst);
    if was_suspended {
        MAIN_PAINT_READY.store(false, Ordering::SeqCst);
        MAIN_REVEAL_WANTED.store(true, Ordering::SeqCst);
        resume_main_webview_inner(app, false, true);
    } else {
        // 预热可能仍在等首帧，也可能刚因后台切歌只恢复了脚本。
        MAIN_REVEAL_WANTED.store(true, Ordering::SeqCst);
        #[cfg(windows)]
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.with_webview(|wv| unsafe {
                let _ = wv.controller().SetIsVisible(true);
            });
        }
        if MAIN_PAINT_READY.load(Ordering::SeqCst)
            && MAIN_REVEAL_WANTED.swap(false, Ordering::SeqCst)
        {
            reveal_main_on_ui_thread(app);
            if MAIN_RESYNC_PENDING.swap(false, Ordering::SeqCst) {
                emit_resumed(app, true);
            }
            return;
        }
    }
    let fallback_ms = if was_suspended { 160 } else { 120 };
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(fallback_ms));
        if WAKE_GEN.load(Ordering::SeqCst) != wake_gen {
            return;
        }
        if MAIN_REVEAL_WANTED.swap(false, Ordering::SeqCst) {
            MAIN_PAINT_READY.store(true, Ordering::SeqCst);
            reveal_main_on_ui_thread(&app2);
        }
        if MAIN_RESYNC_PENDING.swap(false, Ordering::SeqCst) {
            emit_resumed(&app2, true);
        }
        // 慢机器 WebView2 从换出态恢复可能超过 160ms：若 RESUMING 尚未被 JS 排空清零，继续补发通知
        for delay in [430, 1000, 2000] {
            if !RESUMING.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(delay));
            if WAKE_GEN.load(Ordering::SeqCst) != wake_gen || !RESUMING.load(Ordering::SeqCst) {
                break;
            }
            emit_resumed(&app2, true);
        }
    });
}
/// 挂起主窗口 WebView（WebView2 TrySuspend）：托盘隐藏时冻结并释放渲染进程内存。
/// 音频由后端 rodio 播放，桌面歌词进度由后端 monitor 线程直接驱动，
/// 因此即使桌面歌词正在显示，隐藏主窗口后仍可安全挂起主 WebView 回收内存。
pub(crate) fn suspend_main_webview(app: &AppHandle) {
    // The compact queue is an interactive client of the main store.
    if app
        .state::<AppState>()
        .download_queue_busy
        .load(Ordering::SeqCst)
        || crate::compact::is_visible(app)
    {
        return;
    }
    WAKE_GEN.fetch_add(1, Ordering::SeqCst);
    WAKE_NOTIFY_GEN.fetch_add(1, Ordering::SeqCst);
    MAIN_REVEAL_WANTED.store(false, Ordering::SeqCst);
    MAIN_RESYNC_PENDING.store(false, Ordering::SeqCst);
    RESUMING.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    {
        let st = app.state::<AppState>();
        if st.webview_suspended.swap(true, Ordering::SeqCst) {
            return; // 已挂起
        }
        MAIN_PAINT_READY.store(false, Ordering::SeqCst);
        drop(st);
        let Some(win) = app.get_webview_window("main") else {
            app.state::<AppState>()
                .webview_suspended
                .store(false, Ordering::SeqCst);
            RESUMING.store(false, Ordering::SeqCst);
            MAIN_PAINT_READY.store(true, Ordering::SeqCst);
            return;
        };
        let app_for_cb = app.clone();
        if let Err(e) = win.with_webview(move |webview| {
            // 若闭包排队期间用户已快速恢复窗口，放弃本次挂起
            if !app_for_cb
                .try_state::<AppState>()
                .map(|st| st.webview_suspended.load(Ordering::SeqCst))
                .unwrap_or(false)
            {
                return;
            }
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
            use windows::core::Interface as _;
            let controller = webview.controller();
            unsafe {
                let Ok(core) = controller.CoreWebView2() else {
                    eprintln!("[webview] CoreWebView2() 失败");
                    if let Some(st) = app_for_cb.try_state::<AppState>() {
                        st.webview_suspended.store(false, Ordering::SeqCst);
                    }
                    MAIN_PAINT_READY.store(true, Ordering::SeqCst);
                    return;
                };
                let mut bpid = 0u32;
                if core.BrowserProcessId(&mut bpid).is_ok() && bpid != 0 {
                    record_browser_pid(bpid);
                }
                let Ok(cwv3) = core.cast::<ICoreWebView2_3>() else {
                    eprintln!("[webview] cast ICoreWebView2_3 失败");
                    if let Some(st) = app_for_cb.try_state::<AppState>() {
                        st.webview_suspended.store(false, Ordering::SeqCst);
                    }
                    MAIN_PAINT_READY.store(true, Ordering::SeqCst);
                    return;
                };
                // IsVisible=false 是 TrySuspend 的前置条件
                let _ = controller.SetIsVisible(false);
                let app_for_done = app_for_cb.clone();
                let handler =
                    webview2_com::TrySuspendCompletedHandler::create(Box::new(move |hr, ok| {
                        eprintln!("[webview] TrySuspend 完成 hr={hr:?} ok={ok:?}");
                        // 复核在异步 TrySuspend 期间用户是否已恢复窗口（消除快速隐藏→切回白屏竞态）
                        let still_suspended = app_for_done
                            .try_state::<AppState>()
                            .map(|st| st.webview_suspended.load(Ordering::SeqCst))
                            .unwrap_or(false);
                        if !still_suspended {
                            if let Some(win) = app_for_done.get_webview_window("main") {
                                let _ = win.with_webview(|wv| {
                                    // 唤醒方决定是否显示。后台切歌不能在此重新开启合成。
                                    let c = wv.controller();
                                    if let Ok(core) = c.CoreWebView2() {
                                        if let Ok(v3) = core.cast::<ICoreWebView2_3>() {
                                            let _ = v3.Resume();
                                        }
                                    }
                                });
                            }
                            return Ok(());
                        }
                        if ok {
                            let app_trim = app_for_done.clone();
                            // 冻结后 Windows 仍惰性裁剪工作集（实测半分钟才落到底），
                            // 主动换出物理页让内存即刻回落；仅裁剪已冻结的 WebView2 子进程，
                            // 保留活跃的 Rust 音频/托盘宿主工作集热态以加速托盘唤醒。
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_millis(300));
                                let still_suspended = app_trim
                                    .try_state::<AppState>()
                                    .map(|st| st.webview_suspended.load(Ordering::SeqCst))
                                    .unwrap_or(false);
                                if still_suspended {
                                    trim_webview_working_sets(false);
                                }
                            });
                        } else {
                            if let Some(st) = app_for_done.try_state::<AppState>() {
                                st.webview_suspended.store(false, Ordering::SeqCst);
                            }
                            RESUMING.store(false, Ordering::SeqCst);
                            MAIN_PAINT_READY.store(true, Ordering::SeqCst);
                            if let Some(win) = app_for_done.get_webview_window("main") {
                                let _ = win.with_webview(|wv| {
                                    let _ = wv.controller().SetIsVisible(true);
                                });
                            }
                        }
                        Ok(())
                    }));
                if let Err(e) = cwv3.TrySuspend(&handler) {
                    eprintln!("[webview] 挂起失败: {e}");
                    let _ = controller.SetIsVisible(true);
                    if let Some(st) = app_for_cb.try_state::<AppState>() {
                        st.webview_suspended.store(false, Ordering::SeqCst);
                    }
                    RESUMING.store(false, Ordering::SeqCst);
                    MAIN_PAINT_READY.store(true, Ordering::SeqCst);
                }
            }
        }) {
            eprintln!("[webview] with_webview 失败: {e}");
            app.state::<AppState>()
                .webview_suspended
                .store(false, Ordering::SeqCst);
            RESUMING.store(false, Ordering::SeqCst);
            MAIN_PAINT_READY.store(true, Ordering::SeqCst);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// 关闭桌面歌词后立即回收内存：若主窗口当前隐藏，未挂起则立刻挂起、已挂起则立即裁剪工作集
pub(crate) fn trim_if_main_hidden(app: &AppHandle) {
    let main_hidden = app
        .get_webview_window("main")
        .map(|w| !w.is_visible().unwrap_or(true))
        .unwrap_or(false);
    if !main_hidden {
        return;
    }
    let already_suspended = app
        .try_state::<AppState>()
        .map(|st| st.webview_suspended.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !already_suspended {
        let busy_waking = RESUMING.load(Ordering::SeqCst)
            || app
                .try_state::<AppState>()
                .map(|st| !st.pending_wake_events.lock().is_empty())
                .unwrap_or(false);
        if busy_waking {
            schedule_resuspend(app);
            return;
        }
        suspend_main_webview(app);
    } else {
        #[cfg(windows)]
        trim_small_mode(app);
    }
}
/// 缓存已知 WebView2 浏览器主 PID 与子进程快照（30s TTL），避免前台常规场景裁剪频繁全系统枚举进程。
#[cfg(windows)]
static CACHED_BROWSER_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[cfg(windows)]
static CACHED_WEBVIEW_PIDS: std::sync::OnceLock<
    parking_lot::Mutex<(std::time::Instant, Vec<u32>)>,
> = std::sync::OnceLock::new();

#[cfg(windows)]
fn record_browser_pid(pid: u32) {
    if pid != 0 {
        CACHED_BROWSER_PID.store(pid, Ordering::Relaxed);
    }
}

/// 小窗要持续执行脚本，用 WebView2 的低内存目标。主窗单独走 TrySuspend。
#[cfg(windows)]
pub(crate) fn configure_small_webview(win: &tauri::WebviewWindow) {
    // 新建渲染进程后，旧快照仍可能全部存活，却漏掉了新进程。
    if let Some(cache) = CACHED_WEBVIEW_PIDS.get() {
        cache.lock().1.clear();
    }
    let _ = win.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        };
        use windows::core::Interface;
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(v19) = core.cast::<ICoreWebView2_19>() {
                let _ = v19.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
            }
        }
    });
}

/// 小窗首次加载或弹窗销毁后，回收浏览器启动/合成用过的页，保留音频进程热态。
#[cfg(windows)]
pub(crate) fn trim_small_mode(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(650));
        let suspended = app
            .try_state::<AppState>()
            .is_some_and(|st| st.webview_suspended.load(Ordering::SeqCst));
        let mini = crate::window_geom::is_mini_mode()
            && app
                .get_webview_window("main")
                .is_some_and(|w| w.is_visible().unwrap_or(false));
        if (suspended || mini) && !crate::compact::is_visible(&app) {
            trim_webview_working_sets(false);
        }
    });
}

#[cfg(windows)]
fn enumerate_webview_pids() -> Vec<u32> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let snapshot = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let mut entry = PROCESSENTRY32W::default();
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    let mut webview_procs: Vec<(u32, u32)> = Vec::new();
    unsafe {
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let nul = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..nul]);
                if name.eq_ignore_ascii_case("msedgewebview2.exe") {
                    webview_procs.push((entry.th32ProcessID, entry.th32ParentProcessID));
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }

    let my_pid = std::process::id();
    let known_browser = CACHED_BROWSER_PID.load(Ordering::Relaxed);
    let mut targets: Vec<u32> = webview_procs
        .iter()
        .filter(|(pid, ppid)| *ppid == my_pid || (known_browser != 0 && *pid == known_browser))
        .map(|(pid, _)| *pid)
        .collect();
    loop {
        let before = targets.len();
        for (pid, ppid) in &webview_procs {
            if !targets.contains(pid) && targets.contains(ppid) {
                targets.push(*pid);
            }
        }
        if targets.len() == before {
            break;
        }
    }
    targets
}

/// 把本应用及派生的全部 WebView2 子进程（浏览器/GPU/渲染/实用工具）的工作集
/// 换出到待命列表。优先复用 30s 内缓存的 WebView2 PID 列表直接裁剪（零全系统进程快照枚举），
/// 仅在缓存过期或任一进程重启失效时执行一次 ToolHelp 快照刷新。
#[cfg(windows)]
pub(crate) fn trim_webview_working_sets(include_host: bool) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };

    if include_host {
        unsafe {
            let _ = EmptyWorkingSet(GetCurrentProcess());
        }
    }

    let cache = CACHED_WEBVIEW_PIDS.get_or_init(|| {
        parking_lot::Mutex::new((
            std::time::Instant::now() - Duration::from_secs(60),
            Vec::new(),
        ))
    });

    let rights = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA;
    let cached_targets: Option<Vec<u32>> = {
        let guard = cache.lock();
        if !guard.1.is_empty() && guard.0.elapsed() < Duration::from_secs(30) {
            Some(guard.1.clone())
        } else {
            None
        }
    };

    let mut targets = if let Some(list) = cached_targets {
        let mut all_ok = true;
        let mut trimmed = 0usize;
        for &pid in &list {
            if let Ok(h) = unsafe { OpenProcess(rights, false, pid) } {
                unsafe {
                    if EmptyWorkingSet(h).is_ok() {
                        trimmed += 1;
                    }
                    let _ = CloseHandle(h);
                }
            } else {
                all_ok = false;
                break;
            }
        }
        if all_ok {
            eprintln!("[webview] 工作集裁剪完成（缓存命中），进程数 {trimmed}");
            return;
        }
        enumerate_webview_pids()
    } else {
        enumerate_webview_pids()
    };

    targets.sort_unstable();
    targets.dedup();
    {
        let mut guard = cache.lock();
        guard.0 = std::time::Instant::now();
        guard.1 = targets.clone();
    }

    let mut trimmed = 0;
    for pid in targets {
        if let Ok(h) = unsafe { OpenProcess(rights, false, pid) } {
            unsafe {
                if EmptyWorkingSet(h).is_ok() {
                    trimmed += 1;
                }
                let _ = CloseHandle(h);
            }
        }
    }
    eprintln!("[webview] 工作集裁剪完成，进程数 {trimmed}");
}

/// 主动裁剪应用及 WebView2 子进程物理工作集（前台 20s 冷却节流，异步执行不阻塞 UI）：
/// 避免高频切换页面反复抖动内存页表与触发缺页，托盘隐藏挂起仍走无冷却即时裁剪通道。
pub(crate) fn trim_app_memory() {
    #[cfg(windows)]
    {
        use std::sync::atomic::AtomicU64;
        static LAST_TRIM_MS: AtomicU64 = AtomicU64::new(0);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev = LAST_TRIM_MS.load(Ordering::Relaxed);
        if now_ms.saturating_sub(prev) < 20_000 {
            return;
        }
        if LAST_TRIM_MS
            .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        std::thread::spawn(|| {
            trim_webview_working_sets(true);
        });
    }
}

/// 恢复主窗口 WebView。notify=true 时补发播放状态/进度并通知前端
/// 刷新数据（挂起期间发往前端的事件都会被丢弃）。
pub(crate) fn resume_main_webview(app: &AppHandle, notify: bool) {
    resume_main_webview_inner(app, notify, true);
}

fn resume_main_webview_inner(app: &AppHandle, notify: bool, for_show: bool) {
    RESUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    {
        let st = app.state::<AppState>();
        let _queue = st.pending_wake_events.lock();
        if !st.webview_suspended.swap(false, Ordering::SeqCst) && !notify {
            return;
        }
        RESUMING.store(true, Ordering::SeqCst);
    }
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(windows)]
        let _ = win.with_webview(move |webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
            use windows::core::Interface as _;
            let controller = webview.controller();
            unsafe {
                let Ok(core) = controller.CoreWebView2() else {
                    return;
                };
                let mut bpid = 0u32;
                if core.BrowserProcessId(&mut bpid).is_ok() && bpid != 0 {
                    record_browser_pid(bpid);
                }
                let Ok(cwv3) = core.cast::<ICoreWebView2_3>() else {
                    return;
                };
                let _ = cwv3.Resume();
                // 后台按键和队列弹窗只依赖 JS。保持隐藏可避免合成整张主窗并触发
                // visibilitychange 的取色、频谱动画及重复的播放状态同步。
                if for_show {
                    let _ = controller.SetIsVisible(true);
                }
            }
        });
        #[cfg(not(windows))]
        let _ = win;
    }
    if notify {
        let notify_gen = WAKE_NOTIFY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let app2 = app.clone();
        std::thread::spawn(move || {
            // 唤醒只发通知，原始事件始终由 JS 主动排空，慢机器也不会乱序直发。
            for delay in [120, 430, 1000, 2000, 3000] {
                std::thread::sleep(Duration::from_millis(delay));
                if WAKE_NOTIFY_GEN.load(Ordering::SeqCst) != notify_gen {
                    break;
                }
                if !RESUMING.load(Ordering::SeqCst) && delay != 120 {
                    break;
                }
                emit_resumed(&app2, for_show);
            }
        });
    }
}
/// 给 JS 的队列保存 (600ms)、音量落盘 (400ms) 留出后台计时器节流余量。
/// 取流和歌词可能更慢，等待它们完成后再给前端一次同步时间。
pub(crate) fn schedule_resuspend(app: &AppHandle) {
    if !cfg!(windows) {
        return;
    }
    let gen = RESUSPEND_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app2 = app.clone();
    std::thread::spawn(move || {
        let start = std::time::Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(1400));
            if RESUSPEND_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let Some(st) = app2.try_state::<AppState>() else {
                return;
            };
            if st.webview_suspended.load(Ordering::SeqCst) || crate::compact::is_visible(&app2) {
                return;
            }
            if start.elapsed() < Duration::from_secs(8)
                && (RESUMING.load(Ordering::SeqCst)
                    || !st.pending_wake_events.lock().is_empty()
                    || st.engine.has_pending_request()
                    || st.engine.is_busy()
                    || st.dlyrics_state.lock()["lyricsLoading"] == true)
            {
                continue;
            }
            let app = app2.clone();
            let _ = app2.run_on_main_thread(move || {
                if RESUSPEND_GEN.load(Ordering::SeqCst) == gen
                    && app
                        .get_webview_window("main")
                        .is_some_and(|w| !w.is_visible().unwrap_or(true))
                {
                    suspend_main_webview(&app);
                }
            });
            return;
        }
    });
}

/// 发送需要前端主窗口处理的事件。挂起中可丢的事件（如进度帧）直接跳过；
/// 必须处理的事件（如“播完自动切歌”/全局热键）入确定性唤醒队列并唤醒 WebView，
/// 由前端在 `webview://resumed` 完成状态对齐后通过 `drain_wake_events` 顺序消费。
pub(crate) fn emit_to_frontend(
    app: &AppHandle,
    event: &str,
    payload: serde_json::Value,
    wake: bool,
) {
    let state = app.state::<AppState>();
    let mut queue = state.pending_wake_events.lock();
    let suspended = state.webview_suspended.load(Ordering::SeqCst);
    if !suspended && !RESUMING.load(Ordering::SeqCst) && queue.is_empty() {
        drop(queue);
        let _ = app.emit_to("main", event, payload);
        if wake {
            let hidden = app
                .get_webview_window("main")
                .map(|w| !w.is_visible().unwrap_or(true))
                .unwrap_or(false);
            if hidden && !crate::compact::is_visible(app) {
                schedule_resuspend(app);
            }
        }
        return;
    }
    if !wake {
        return;
    }
    let first = queue.is_empty();
    enqueue_wake_event(&mut queue, event.to_string(), payload);
    drop(queue);
    if first || suspended {
        // 包括托盘预唤醒（用户未松开按键）期间的第一条事件。
        resume_main_webview_inner(app, true, false);
        schedule_resuspend(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_event_queue_dedupes_ended_and_caps_fifo() {
        let mut q = Vec::new();
        enqueue_wake_event(&mut q, "player://ended".into(), serde_json::json!({}));
        enqueue_wake_event(&mut q, "player://ended".into(), serde_json::json!({}));
        assert_eq!(q.len(), 1);

        for i in 0..40 {
            enqueue_wake_event(
                &mut q,
                "media://control".into(),
                serde_json::json!({ "action": "next", "seq": i }),
            );
        }
        assert_eq!(q.len(), 32);
        assert_eq!(q.last().unwrap().1["seq"], 39);
    }
}
