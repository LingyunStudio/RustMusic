//! 主窗口 WebView 的挂起/恢复（WebView2 TrySuspend）：托盘隐藏时冻结渲染进程回收内存。
//! 音频由后端 rodio 播放，不依赖 WebView，挂起不影响播放。
use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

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

pub(crate) fn show_main(app: &AppHandle) {
    let was_suspended = app
        .try_state::<AppState>()
        .map(|st| st.webview_suspended.load(Ordering::SeqCst))
        .unwrap_or(false);
    if !was_suspended {
        reveal_main_on_ui_thread(app);
        return;
    }
    // 先恢复 WebView（Resume + SetIsVisible(true)），再延迟显示窗口：
    // 恢复后的前几帧合成器/毛玻璃背景/封面图需要重新采样渲染，
    // 直接 show 会看到 1~2 帧过渡画面（闪屏）。等渲染稳定后再显示，
    // 过渡帧发生在窗口不可见期间，用户看不到。
    resume_main_webview(app, true);
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        reveal_main_on_ui_thread(&app2);
    });
}
/// 挂起主窗口 WebView（WebView2 TrySuspend）：托盘隐藏时冻结并释放渲染进程内存。
/// 音频由后端 rodio 播放，不依赖 WebView，挂起不影响播放。
/// 桌面歌词"开启"（显示中）时不挂起：悬浮窗的歌词/暂停状态依赖主 WebView
/// 的推送。窗口本体常驻（关闭=隐藏），以可见性为准——按存在性判断的话，
/// 关掉歌词后主窗口会永远无法挂起回收内存
pub(crate) fn suspend_main_webview(app: &AppHandle) {
    let dlyrics_visible = app
        .get_webview_window("desktop-lyrics")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if dlyrics_visible {
        return;
    }
    #[cfg(windows)]
    {
        let st = app.state::<AppState>();
        if st.webview_suspended.swap(true, Ordering::SeqCst) {
            return; // 已挂起
        }
        drop(st);
        let Some(win) = app.get_webview_window("main") else {
            app.state::<AppState>()
                .webview_suspended
                .store(false, Ordering::SeqCst);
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
                    return;
                };
                let Ok(cwv3) = core.cast::<ICoreWebView2_3>() else {
                    eprintln!("[webview] cast ICoreWebView2_3 失败");
                    if let Some(st) = app_for_cb.try_state::<AppState>() {
                        st.webview_suspended.store(false, Ordering::SeqCst);
                    }
                    return;
                };
                // IsVisible=false 是 TrySuspend 的前置条件
                let _ = controller.SetIsVisible(false);
                let app_for_done = app_for_cb.clone();
                let handler =
                    webview2_com::TrySuspendCompletedHandler::create(Box::new(move |hr, ok| {
                        eprintln!("[webview] TrySuspend 完成 hr={hr:?} ok={ok:?}");
                        if ok {
                            let app_trim = app_for_done.clone();
                            // 冻结后 Windows 仍惰性裁剪工作集（实测半分钟才落到底），
                            // 主动换出物理页让内存即刻回落；延迟后先复核仍处于挂起态再裁剪
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_millis(800));
                                let still_suspended = app_trim
                                    .try_state::<AppState>()
                                    .map(|st| st.webview_suspended.load(Ordering::SeqCst))
                                    .unwrap_or(false);
                                if still_suspended {
                                    trim_webview_working_sets();
                                }
                            });
                        } else {
                            if let Some(st) = app_for_done.try_state::<AppState>() {
                                st.webview_suspended.store(false, Ordering::SeqCst);
                            }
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
                }
            }
        }) {
            eprintln!("[webview] with_webview 失败: {e}");
            app.state::<AppState>()
                .webview_suspended
                .store(false, Ordering::SeqCst);
        }
    }
    #[cfg(not(windows))]
    {
        // WebKitGTK 无 WebView2 TrySuspend 对应机制：Linux 上主 WebView 保持
        // 后台运行（仅隐藏窗口）。webview_suspended 保持 false，事件推送、
        // 托盘控制、后台切歌路径全部按未挂起流程走，行为正确
        let _ = app;
    }
}
/// 把本应用派生的全部 WebView2 子进程（浏览器/GPU/渲染/实用工具）的工作集
/// 换出到待命列表。TrySuspend 冻结进程后 Windows 要几十秒才惰性裁剪完物理页，
/// EmptyWorkingSet 立即完成这一步；恢复时页面从待命列表软错误换回，代价可忽略
#[cfg(windows)]
fn trim_webview_working_sets() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };

    let snapshot = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(s) => s,
        Err(_) => return,
    };
    let mut entry = PROCESSENTRY32W::default();
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    let mut webview_procs: Vec<(u32, u32)> = Vec::new(); // (pid, ppid)
    unsafe {
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                // 必须按首个 NUL 截断：复用 entry 时短进程名后面会残留上一条长进程名的尾字节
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

    // 归属判定：浏览器进程父 PID = 本应用，渲染/GPU/工具进程父 PID = 浏览器进程
    let my_pid = std::process::id();
    let mut targets: Vec<u32> = webview_procs
        .iter()
        .filter(|(_, ppid)| *ppid == my_pid)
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

    let rights = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA;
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
/// 延迟重挂起代次：每次唤醒或收到新后台事件自增，旧定时线程到期直接作废
static RESUSPEND_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 恢复主窗口 WebView。notify=true 时补发播放状态/进度并通知前端
/// 刷新数据（挂起期间发往前端的事件都会被丢弃）。
pub(crate) fn resume_main_webview(app: &AppHandle, notify: bool) {
    RESUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    {
        let st = app.state::<AppState>();
        if !st.webview_suspended.swap(false, Ordering::SeqCst) && !notify {
            return;
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        #[cfg(windows)]
        let _ = win.with_webview(|webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
            use windows::core::Interface as _;
            let controller = webview.controller();
            unsafe {
                let Ok(core) = controller.CoreWebView2() else {
                    return;
                };
                let Ok(cwv3) = core.cast::<ICoreWebView2_3>() else {
                    return;
                };
                let _ = cwv3.Resume();
                let _ = controller.SetIsVisible(true);
            }
        });
        #[cfg(not(windows))]
        let _ = win;
    }
    if notify {
        let app2 = app.clone();
        std::thread::spawn(move || {
            // 等 WebView 完全恢复后再补发，事件才不会被丢
            std::thread::sleep(Duration::from_millis(250));
            {
                let st = app2.state::<AppState>();
                st.engine.resync_ui();
            }
            let _ = app2.emit("webview://resumed", serde_json::json!({}));
        });
    }
}
/// 窗口仍隐藏时延迟重新挂起（短暂唤醒处理完托盘操作/换曲后回收内存）
pub(crate) fn schedule_resuspend(app: &AppHandle) {
    let gen = RESUSPEND_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        if RESUSPEND_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let hidden = app2
            .get_webview_window("main")
            .map(|w| !w.is_visible().unwrap_or(false))
            .unwrap_or(false);
        if hidden {
            suspend_main_webview(&app2);
        }
    });
}
