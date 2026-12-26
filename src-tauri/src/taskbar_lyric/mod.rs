//! 任务栏歌词（Windows 10/11）：默认在托盘左侧，可按显示器移动到其他空位。
//!
//! 原理：`Shell_TrayWnd`（主屏任务栏）与 `Shell_SecondaryTrayWnd`（副屏任务栏，
//! 每个副显示器一个）的窗口层级稳定存在。主屏任务栏含 `TrayNotifyWnd`
//! （托盘/折叠箭头区）；副屏没有托盘区窗口，且新版 Win11 副屏右缘有镜像的
//! 系统时钟。用 UIA 只读测量图标范围，选择能容纳歌词的空白段。
//! 把一个可悬停的 32bpp ARGB 图层窗口以 WS_POPUP + SetParent 嵌入任务栏
//!（跨进程不允许直接 CreateWindowEx(WS_CHILD)，TrafficMonitor 同款做法）。
//! 托盘图标增减会改变托盘区宽度，200ms 定时器重读位置自动跟随——
//! 任务栏自动隐藏/全屏应用覆盖时随父窗口一起消失，无需额外处理。
//! 支持选择显示器：全部（默认）/ 指定显示器（按显示器设备名匹配）。
//!
//! 文字渲染走 DirectWrite + Direct2D（软件 DC 目标画进 32bpp DIB），
//! 与系统任务栏原生文字同源：伽马校正的字形抗锯齿、精确的字体选择
//!（GDI 路径在此场景下笔画发虚，已弃用）。超宽歌词按像素宽度二分截断
//! 并追加省略号。
//!
//! 数据流与菜单栏歌词（Linux）共用前端管线：状态帧 → 行变化才 IPC
//! → 本模块 PostMessage 唤醒渲染线程。歌词窗口常驻本进程，应用退出即销毁，
//! 因此没有 Linux 文件方案的 staleness/心跳问题。
//!
//! 线程模型：全部 Win32 操作都在专属线程（消息循环线程）执行，命令线程只
//! 更新共享状态后 PostMessage 唤醒。控制枢纽是一个 HWND_MESSAGE 消息窗口，
//! 歌词窗口按需延迟创建/销毁，开启但未播放时保留控制入口。

use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::MonitorFromWindow;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, FindWindowW,
    GetAncestor, GetMessageW, GetWindowRect, IsWindow, KillTimer, PostMessageW, RegisterClassExW,
    SetParent, SetTimer, SetWindowPos, ShowWindow, TranslateMessage, UpdateLayeredWindow,
    CS_HREDRAW, CS_VREDRAW, GA_PARENT, HWND_MESSAGE, HWND_TOP, MSG,
    SET_WINDOW_POS_FLAGS, SHOW_WINDOW_CMD, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SW_SHOWNOACTIVATE, ULW_ALPHA, WINDOW_EX_STYLE, WINDOW_STYLE, WM_DESTROY, WM_TIMER, WNDCLASSEXW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_POPUP,
};
use windows::core::{w, Interface, PCWSTR};


mod controls;
mod displays;
mod position;
mod render;
pub(crate) mod thumbnail;
mod timeline;
mod tooltip;
mod zone;
pub use displays::{DisplayInfo, list_displays};
use displays::monitor_device_of;

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode { Order, Repeat, Single, Shuffle }

impl Mode {
    /// 两个原生入口共用 SVG 栅格化的透明度蒙版（scripts/render-lyric-modes.ps1）。
    fn mask(self, size: u32) -> image::GrayImage {
        static MASKS: std::sync::LazyLock<image::GrayImage> = std::sync::LazyLock::new(|| {
            let atlas = image::load_from_memory(include_bytes!("../../icons/lyrics-modes.png"))
                .expect("embedded mode icons").into_rgba8();
            image::GrayImage::from_fn(atlas.width(), atlas.height(), |x, y| {
                image::Luma([atlas.get_pixel(x, y).0[3]])
            })
        });
        let index = match self {
            Self::Order | Self::Repeat => 0,
            Self::Single => 1,
            Self::Shuffle => 2,
        };
        let side = MASKS.height();
        let tile = image::imageops::crop_imm(&*MASKS, index * side, 0, side, side);
        image::imageops::resize(&*tile, size, size, image::imageops::FilterType::Lanczos3)
    }
}

/// 共享状态（命令线程写、渲染线程读）
#[derive(Clone)]
struct Shared {
    /// 功能开关；关闭时销毁全部歌词窗口
    enabled: bool,
    /// 当前歌词或标题，只有同步行带千分比进度
    text: String,
    progress: Option<u16>,
    playing: bool,
    mode: Mode,
    /// 用户自选颜色（"#rrggbb[aa]"；None/非法 = 默认色随任务栏深浅）
    color: Option<String>,
    /// 显示器选择："all" = 全部；其它 = 显示器设备名（\\.\DISPLAYn）
    display: String,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared {
    enabled: false,
    text: String::new(),
    progress: None,
    playing: false,
    mode: Mode::Order,
    color: None,
    display: String::new(),
});

/// 控制枢纽窗口（HWND_MESSAGE，渲染线程内创建）
static CTL_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// WM_APP 基址：共享状态有变更，按需创建/隐藏/渲染歌词窗口
const WM_APP_RENDER: u32 = 0x8000;
const TIMER_ANCHOR: usize = 1;

const LYRIC_CLASS: PCWSTR = w!("RustMusic_TaskbarLyric");
const CTL_CLASS: PCWSTR = w!("RustMusic_TaskbarLyricCtl");

/// 已嵌入的歌词窗口（tray hwnd → lyric hwnd），渲染线程私有
static LYRIC_WINDOWS: Mutex<Vec<(isize, isize)>> = Mutex::new(Vec::new());

/// 同步歌词行（毫秒, 文本）：前端在歌词加载/切歌时整包推送。
/// WebView 挂起期间前端停摆（托盘挂起回收渲染内存），行推进改由
/// monitor 线程按引擎播放位置驱动（auto_tick），不依赖前端逐行推送
static AUTO_LINES: Mutex<timeline::Timeline> = Mutex::new(timeline::Timeline {
    lines: Vec::new(),
    offset: 0,
});

static SPAWNED: AtomicBool = AtomicBool::new(false);
static ENABLED_FLAG: AtomicBool = AtomicBool::new(false);
static TIMER_ACTIVE: AtomicBool = AtomicBool::new(false);

/// 无锁读取当前是否开启任务栏歌词（供 monitor 循环快速跳过字符串分配）
pub fn is_enabled() -> bool {
    ENABLED_FLAG.load(Ordering::Relaxed)
}

/// 启动渲染线程（进程生命周期一次；setup 阶段调用，重复调用为无操作）
pub fn spawn(app: tauri::AppHandle) {
    if SPAWNED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = APP.set(app);
    std::thread::Builder::new()
        .name("taskbar-lyric".into())
        .spawn(run)
        .expect("taskbar-lyric 线程启动失败");
}

/// 命令线程入口：更新开关并唤醒渲染线程
pub fn set_enabled(on: bool) {
    ENABLED_FLAG.store(on, Ordering::Relaxed);
    SHARED.lock().enabled = on;
    wake_render();
}

/// 命令线程入口：更新当前行并唤醒渲染线程
pub fn push_line(text: String, color: Option<String>) {
    {
        let mut s = SHARED.lock();
        if s.text != text {
            s.text = text;
            s.progress = None;
        }
        s.color = color;
    }
    wake_render();
}

/// 命令线程入口：更新显示器选择（"all" 或显示器设备名）
pub fn set_display(display: String) {
    SHARED.lock().display = display;
    wake_render();
}

/// 前端整包推送同步歌词行（歌词加载/切歌时一次；空 = 无同步歌词，
/// 用 ♪ 标题回落）。行推进由 monitor 线程 auto_tick 驱动
pub fn set_lines(mut lines: Vec<crate::models::LyricLine>, offset: i64) {
    lines.retain(|l| l.time_ms.is_some());
    lines.sort_by_key(|l| l.time_ms);
    *AUTO_LINES.lock() = timeline::Timeline { lines, offset };
}

pub fn set_mode(mode: &str) {
    SHARED.lock().mode = match mode {
        "all" => Mode::Repeat,
        "one" => Mode::Single,
        "shuffle" => Mode::Shuffle,
        _ => Mode::Order,
    };
    wake_render();
}

/// 前端改色（设置页取色时）；当前行文本由 auto_tick / 既有推送保持
pub fn set_color(color: Option<String>) {
    SHARED.lock().color = color;
    wake_render();
}

/// monitor 线程每帧调用：按引擎播放位置推进当前行。
/// 前奏与间奏保留曲名，确保随时可以弹出。
pub fn auto_tick<F>(pos_ms: u64, dur_ms: u64, playing: bool, fallback: F)
where
    F: FnOnce() -> Option<String>,
{
    let lines = AUTO_LINES.lock();
    let current = lines.current(pos_ms, dur_ms);
    let title = if current.is_none() { fallback() } else { None };
    let text = current.map(|l| l.0).or(title.as_deref()).unwrap_or_default();
    let progress = current.map(|l| l.1);
    let mut s = SHARED.lock();
    if !s.enabled || (s.text == text && s.progress == progress && s.playing == playing) {
        return;
    }
    if s.text != text {
        s.text = text.to_owned();
    }
    s.progress = progress;
    s.playing = playing;
    drop(s);
    wake_render();
}

fn wake_render() {
    let h = CTL_HWND.load(Ordering::Acquire);
    if h != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(h as *mut _)), WM_APP_RENDER, WPARAM(0), LPARAM(0));
        }
    }
}

fn run() {
    unsafe {
        // 渲染上下文先于消息循环就绪（失败则功能静默失效，仅留日志）
        render::init();

        let hinstance = match GetModuleHandleW(None) {
            Ok(h) => h.into(),
            Err(e) => {
                eprintln!("[taskbar-lyric] GetModuleHandleW 失败: {e}");
                return;
            }
        };
        // 控制枢纽窗口：仅收消息，永不显示
        let wc_ctl = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(ctl_wnd_proc),
            hInstance: hinstance,
            lpszClassName: CTL_CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&wc_ctl) == 0 {
            eprintln!("[taskbar-lyric] 注册控制窗口类失败");
            return;
        }
        let ctl = match CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CTL_CLASS,
            w!("RustMusic 任务栏歌词控制"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(hinstance),
            None,
        ) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("[taskbar-lyric] 创建控制窗口失败: {e}");
                return;
            }
        };
        CTL_HWND.store(ctl.0 as isize, Ordering::Release);
        // 锚定定时器按需启停：仅当用户开启任务栏歌词后才在 apply_state 内启动 200ms SetTimer，
        // 未启用时零周期唤醒，降低空闲后台 CPU/功耗。

        // 歌词窗口类（实际嵌入任务栏的显示窗口）
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(lyric_wnd_proc),
            hInstance: hinstance,
            lpszClassName: LYRIC_CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&wc) == 0 {
            eprintln!("[taskbar-lyric] 注册歌词窗口类失败");
            return;
        }

        wake_render();
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}


unsafe extern "system" fn ctl_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_APP_RENDER => {
            apply_state();
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == TIMER_ANCHOR => {
            // 定时心跳与命令路径共用：顺带兜底显示器热插拔、
            // explorer 重启、新任务栏出现等静默变化
            apply_state();
            LRESULT(0)
        }
        WM_DESTROY => {
            let _ = KillTimer(Some(hwnd), TIMER_ANCHOR);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe extern "system" fn lyric_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if controls::handle(hwnd, msg, wparam, lparam) {
        return LRESULT(1);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// 按共享状态创建/隐藏/渲染全部歌词窗口（渲染线程内执行）。
/// WM_TIMER 与 WM_APP_RENDER 共用，幂等无变更时开销极小
unsafe fn apply_state() {
    let state = SHARED.lock().clone();
    if !state.enabled {
        let h = CTL_HWND.load(Ordering::Acquire);
        if h != 0 && TIMER_ACTIVE.swap(false, Ordering::SeqCst) {
            let _ = KillTimer(Some(HWND(h as *mut _)), TIMER_ANCHOR);
        }
        destroy_all();
        return;
    }
    let h = CTL_HWND.load(Ordering::Acquire);
    if h != 0 && !TIMER_ACTIVE.swap(true, Ordering::SeqCst) {
        // 锚定心跳 600ms：歌词换行由 WM_APP_RENDER 0ms 即时驱动，定时器仅兜底托盘图标增减/资源管理器重启
        let _ = SetTimer(Some(HWND(h as *mut _)), TIMER_ANCHOR, 600, None);
    }
    let taskbars = match_taskbars(&state.display);
    prune_windows(&taskbars);
    for tray in taskbars {
        let Some(hwnd) = ensure_lyric_window(tray) else {
            continue;
        };
        render::render_line(hwnd, tray, &state);
        tooltip::sync(hwnd, &state);
    }
}

/// 枚举全部任务栏窗口（主屏 Shell_TrayWnd + 副屏 Shell_SecondaryTrayWnd）
unsafe fn enum_taskbars() -> Vec<HWND> {
    let mut v = Vec::new();
    if let Ok(t) = FindWindowW(w!("Shell_TrayWnd"), None) {
        if IsWindow(Some(t)).as_bool() {
            v.push(t);
        }
    }
    let mut prev = None;
    loop {
        let next = match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
            Ok(h) => h,
            Err(_) => break,
        };
        if IsWindow(Some(next)).as_bool() {
            v.push(next);
        }
        prev = Some(next);
    }
    v
}

/// 显示器选择 → 参与显示的任务栏列表。"all" = 全部；
/// 指定设备名时按任务栏所在显示器匹配，匹配不到（显示器已拔）回落空
unsafe fn match_taskbars(display: &str) -> Vec<HWND> {
    let all = enum_taskbars();
    if display.is_empty() || display == "all" {
        return all;
    }
    all.into_iter()
        .filter(|t| monitor_device_of(*t).as_deref() == Some(display))
        .collect()
}

/// 清理不再参与显示/已失效的歌词窗口
unsafe fn prune_windows(current: &[HWND]) {
    let mut map = LYRIC_WINDOWS.lock();
    let cur: Vec<isize> = current.iter().map(|h| h.0 as isize).collect();
    map.retain(|(tray, lyric)| {
        if cur.contains(tray) && IsWindow(Some(HWND(*lyric as *mut _))).as_bool() {
            true
        } else {
            let _ = DestroyWindow(HWND(*lyric as *mut _));
            render::forget_hwnd(*lyric);
            false
        }
    });
    zone::prune_dead_zones();
}

unsafe fn destroy_all() {
    for (_, lyric) in LYRIC_WINDOWS.lock().drain(..) {
        let hwnd = HWND(lyric as *mut _);
        if IsWindow(Some(hwnd)).as_bool() {
            let _ = DestroyWindow(hwnd);
        }
        render::forget_hwnd(lyric);
    }
    zone::prune_dead_zones();
}

/// 延迟创建歌词窗口并嵌入对应任务栏；父子关系失效（explorer 重启）时重嵌
unsafe fn ensure_lyric_window(tray: HWND) -> Option<HWND> {
    {
        let map = LYRIC_WINDOWS.lock();
        if let Some((_, lyric)) = map.iter().find(|(t, _)| *t == tray.0 as isize) {
            let h = HWND(*lyric as *mut _);
            if IsWindow(Some(h)).as_bool() {
                if GetAncestor(h, GA_PARENT) != tray {
                    let _ = SetParent(h, Some(tray));
                }
                return Some(h);
            }
        }
    }
    let hinstance = GetModuleHandleW(None).ok()?.into();
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_NOACTIVATE,
        LYRIC_CLASS,
        w!("RustMusic 任务栏歌词"),
        WS_POPUP,
        0,
        0,
        10,
        10,
        None,
        None,
        Some(hinstance),
        None,
    )
    .ok()?;
    if SetParent(hwnd, Some(tray)).is_err() {
        eprintln!("[taskbar-lyric] SetParent 嵌入任务栏失败");
        let _ = DestroyWindow(hwnd);
        return None;
    }
    LYRIC_WINDOWS
        .lock()
        .push((tray.0 as isize, hwnd.0 as isize));
    Some(hwnd)
}

unsafe fn find_tray_notify(tray: HWND) -> Option<HWND> {
    FindWindowExW(Some(tray), None, w!("TrayNotifyWnd"), None)
        .ok()
        .filter(|t| IsWindow(Some(*t)).as_bool())
}
