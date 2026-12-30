//! Windows media surfaces. A single playback sample drives the Explorer
//! overlay and taskbar thumbnail, even when the WebView is suspended.
//! The overlay owns its own message loop. The DWM subclass stays on the UI thread.

use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;

use windows::core::{w, Interface, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::MonitorFromWindow;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, FindWindowW,
    GetAncestor, GetMessageW, GetWindowRect, IsWindow, KillTimer, PostMessageW, RegisterClassExW,
    SetParent, SetTimer, SetWindowPos, ShowWindow, TranslateMessage, UpdateLayeredWindow,
    CS_HREDRAW, CS_VREDRAW, GA_PARENT, HWND_MESSAGE, HWND_TOP, MSG, SET_WINDOW_POS_FLAGS,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WINDOW_EX_STYLE,
    WINDOW_STYLE, WM_DESTROY, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_POPUP,
};

mod cues;
mod displays;
mod input;
pub(crate) mod peek;
mod render;
mod transport;
mod zone;
use displays::monitor_device_of;
pub use displays::{list_displays, DisplayInfo};

use transport::{Mode, Playback};

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
static CUES: std::sync::LazyLock<Mutex<cues::Cues>> = std::sync::LazyLock::new(Default::default);

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Align {
    Left,
    Center,
    #[default]
    Right,
}

#[derive(Clone)]
struct Shared {
    /// 功能开关；关闭时销毁全部歌词窗口
    enabled: bool,
    playback: Playback,
    fill: Option<u16>,
    text: String,
    song: String,
    artist: String,
    pos_ms: u64,
    dur_ms: u64,
    pos_at: Option<std::time::Instant>,
    line_changed_at: Option<std::time::Instant>,
    line_elapsed_ms: u64,
    /// 与桌面歌词一致的配色：已唱染色（默认 #ffc45e）与未唱底色（默认 #ffffff）
    sung: windows::Win32::Foundation::COLORREF,
    unsung: windows::Win32::Foundation::COLORREF,
    /// 显示器选择："all" = 全部；其它 = 显示器设备名（\\.\DISPLAYn）
    display: String,
    /// 歌词对齐方式：默认右对齐（贴近右侧托盘图标，消除空白间隙）
    align: Align,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared {
    enabled: false,
    playback: Playback {
        mode: Mode::Linear,
        playing: false,
        locked: false,
        desktop: false,
        lang: crate::i18n::Lang::Zh,
    },
    fill: None,
    text: String::new(),
    song: String::new(),
    artist: String::new(),
    pos_ms: 0,
    dur_ms: 0,
    pos_at: None,
    line_changed_at: None,
    line_elapsed_ms: 0,
    sung: windows::Win32::Foundation::COLORREF(0x5ec4ff),
    unsung: windows::Win32::Foundation::COLORREF(0xffffff),
    display: String::new(),
    align: Align::Right,
});

/// 控制枢纽窗口（HWND_MESSAGE，渲染线程内创建）
static CTL_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// WM_APP 基址：共享状态有变更，按需创建/隐藏/渲染歌词窗口
const WM_APP_RENDER: u32 = 0x8000;
const TIMER_ANCHOR: usize = 1;
const TIMER_SCROLL: usize = 3;

const LYRIC_CLASS: PCWSTR = w!("RustMusic_TaskbarLyric");
const CTL_CLASS: PCWSTR = w!("RustMusic_TaskbarLyricCtl");

/// 已嵌入的歌词窗口（tray hwnd → lyric hwnd），渲染线程私有
static LYRIC_WINDOWS: Mutex<Vec<(isize, isize)>> = Mutex::new(Vec::new());

static TIMER_ACTIVE: AtomicBool = AtomicBool::new(false);
static SCROLL_TIMER_ACTIVE: AtomicBool = AtomicBool::new(false);
static SWITCH: Mutex<()> = Mutex::new(());
static FIRST_PAINT: Mutex<Option<std::sync::mpsc::Sender<()>>> = Mutex::new(None);

pub fn spawn(handle: tauri::AppHandle) {
    if APP.set(handle).is_err() {
        return;
    }
    if let Err(e) = std::thread::Builder::new()
        .name("taskbar-lyric".into())
        .spawn(run)
    {
        eprintln!("[taskbar] {e}");
    }
}

// Switching from a visible desktop lyric is transactional. Do not close it
// until Explorer has accepted at least one frame on the requested display.
pub fn enable(on: bool, confirm: bool) -> Result<(), String> {
    let _serial = SWITCH.lock();
    let previous = SHARED.lock().enabled;
    let (tx, rx) = std::sync::mpsc::channel();
    if on && confirm {
        *FIRST_PAINT.lock() = Some(tx);
    }
    SHARED.lock().enabled = on;
    wake_render();
    if on && confirm && rx.recv_timeout(std::time::Duration::from_secs(3)).is_err() {
        FIRST_PAINT.lock().take();
        SHARED.lock().enabled = previous;
        wake_render();
        return Err(crate::i18n::pick(
            "任务栏暂时没有可用位置，已保留悬浮歌词",
            "No space on the taskbar. Desktop lyrics remain open.",
        )
        .into());
    }
    Ok(())
}

pub fn transport(name: &str) {
    SHARED.lock().playback.mode = match name {
        "one" => Mode::One,
        "all" => Mode::All,
        "shuffle" => Mode::Shuffle,
        _ => Mode::Linear,
    };
    wake_render();
}
pub fn set_display(display: String) {
    SHARED.lock().display = display;
    wake_render();
}
pub fn set_align(align: &str) {
    let next = match align.trim() {
        "left" => Align::Left,
        "center" => Align::Center,
        _ => Align::Right,
    };
    let mut s = SHARED.lock();
    if s.align != next {
        s.align = next;
        let repaint = s.enabled;
        drop(s);
        if repaint {
            wake_render();
        }
    }
}
pub fn set_color(color: Option<String>) {
    if let Some(c) = color.as_deref().and_then(render::parse_color) {
        SHARED.lock().unsung = c;
        wake_render();
    }
}
pub fn ingest(patch: &serde_json::Value) {
    CUES.lock().update(patch);
    if let Some(colors) = patch.get("colors") {
        let mut shared = SHARED.lock();
        let mut changed = false;
        if let Some(sung) = colors
            .get("sung")
            .and_then(|v| v.as_str())
            .and_then(render::parse_color)
        {
            if shared.sung != sung {
                shared.sung = sung;
                changed = true;
            }
        }
        if let Some(unsung) = colors
            .get("unsung")
            .and_then(|v| v.as_str())
            .and_then(render::parse_color)
        {
            if shared.unsung != unsung {
                shared.unsung = unsung;
                changed = true;
            }
        }
        let repaint = shared.enabled && changed;
        drop(shared);
        if repaint {
            wake_render();
        }
    }
}

pub fn tick(
    track: Option<&crate::engine::TrackInfo>,
    pos: u64,
    duration: u64,
    playing: bool,
    desktop: bool,
    locked: bool,
) {
    let cues = CUES.lock();
    let sample = cues.sample(track, pos, duration);
    let fill = sample.fill;
    let mut shared = SHARED.lock();
    let playback = Playback {
        mode: shared.playback.mode,
        playing,
        desktop,
        locked,
        lang: crate::i18n::current_lang(),
    };
    let text = if sample.line.is_empty() {
        sample.title
    } else {
        sample.line
    };
    let now = std::time::Instant::now();
    let repaint = shared.enabled
        && (shared.text != text || shared.fill != fill || shared.playback != playback);
    if shared.text != text {
        text.clone_into(&mut shared.text);
        shared.line_changed_at = Some(now);
    } else if shared.line_changed_at.is_none() {
        shared.line_changed_at = Some(now);
    }
    if shared.song != sample.title {
        sample.title.clone_into(&mut shared.song);
    }
    if shared.artist != sample.artist {
        sample.artist.clone_into(&mut shared.artist);
    }
    shared.pos_ms = pos;
    shared.dur_ms = duration;
    shared.pos_at = Some(now);
    shared.playback = playback;
    shared.fill = fill;
    drop(shared);
    if repaint {
        wake_render();
    }
    peek::update(sample, playback);
}

// Explorer may raise its own topmost window after Start or the tray opens.
// Check only actual intersections and never take focus away from the user.
pub fn check_overlap(win: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::UI::WindowsAndMessaging::*;
    let Ok(handle) = win.hwnd() else { return };
    let hwnd = HWND(handle.0);
    unsafe {
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 == 0 {
            return;
        }
        let mut area = RECT::default();
        if GetWindowRect(hwnd, &mut area).is_err() {
            return;
        }
        for tray in enum_taskbars() {
            let mut bar = RECT::default();
            if GetWindowRect(tray, &mut bar).is_err() {
                continue;
            }
            let (l, r) = (area.left.max(bar.left), area.right.min(bar.right));
            let (t, b) = (area.top.max(bar.top), area.bottom.min(bar.bottom));
            if l >= r || t >= b {
                continue;
            }
            let top = WindowFromPoint(POINT {
                x: (l + r) / 2,
                y: (t + b) / 2,
            });
            if GetAncestor(top, GA_ROOT) == tray {
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS,
                );
                break;
            }
        }
    }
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
        // 锚定定时器按需启停：仅当用户开启任务栏歌词后才在 apply_state 内启动 600ms SetTimer，
        // 未启用时零周期唤醒，降低空闲后台 CPU/功耗。

        // 歌词窗口类（实际嵌入任务栏的显示窗口）
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW | windows::Win32::UI::WindowsAndMessaging::CS_DBLCLKS,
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
        WM_TIMER if wparam.0 == TIMER_ANCHOR || wparam.0 == TIMER_SCROLL => {
            // 锚定心跳（600ms）与超宽歌词平滑滚动帧（33ms 按需启停）共用渲染入口
            apply_state();
            LRESULT(0)
        }
        WM_DESTROY => {
            let _ = KillTimer(Some(hwnd), TIMER_ANCHOR);
            let _ = KillTimer(Some(hwnd), TIMER_SCROLL);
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
    input::message(hwnd, msg, wparam, lparam)
        .unwrap_or_else(|| DefWindowProcW(hwnd, msg, wparam, lparam))
}

/// 按共享状态创建/隐藏/渲染全部歌词窗口（渲染线程内执行）。
/// WM_TIMER 与 WM_APP_RENDER 共用，幂等无变更时开销极小
unsafe fn apply_state() {
    let mut state = SHARED.lock().clone();
    let h = CTL_HWND.load(Ordering::Acquire);
    if !state.enabled {
        if h != 0 {
            if TIMER_ACTIVE.swap(false, Ordering::SeqCst) {
                let _ = KillTimer(Some(HWND(h as *mut _)), TIMER_ANCHOR);
            }
            if SCROLL_TIMER_ACTIVE.swap(false, Ordering::SeqCst) {
                let _ = KillTimer(Some(HWND(h as *mut _)), TIMER_SCROLL);
            }
        }
        destroy_all();
        return;
    }
    if h != 0 && !TIMER_ACTIVE.swap(true, Ordering::SeqCst) {
        // 锚定心跳 600ms：歌词换行由 WM_APP_RENDER 0ms 即时驱动，定时器仅兜底托盘图标增减/资源管理器重启
        let _ = SetTimer(Some(HWND(h as *mut _)), TIMER_ANCHOR, 600, None);
    }
    state.line_elapsed_ms = state
        .line_changed_at
        .map_or(0, |t| t.elapsed().as_millis() as u64);
    if state.playback.playing && state.fill.is_some() {
        if let Some(at) = state.pos_at {
            let live_pos = state.pos_ms.saturating_add(at.elapsed().as_millis() as u64);
            let capped = if state.dur_ms > 0 {
                live_pos.min(state.dur_ms)
            } else {
                live_pos
            };
            if let Some(live_fill) =
                CUES.lock()
                    .fill_at(&state.song, &state.artist, capped, state.dur_ms)
            {
                state.fill = Some(live_fill);
            }
        }
    }
    let taskbars = match_taskbars(&state.display);
    prune_windows(&taskbars);
    let mut need_scroll_timer = false;
    for tray in taskbars {
        let Some(hwnd) = ensure_lyric_window(tray) else {
            continue;
        };
        let (painted, animating_scroll) = render::render_line(hwnd, tray, &state);
        need_scroll_timer |= animating_scroll;
        if painted {
            if let Some(notify) = FIRST_PAINT.lock().take() {
                let _ = notify.send(());
            }
        }
    }
    if h != 0 {
        let ctl = HWND(h as *mut _);
        if need_scroll_timer {
            if !SCROLL_TIMER_ACTIVE.swap(true, Ordering::SeqCst) {
                let _ = SetTimer(Some(ctl), TIMER_SCROLL, 33, None);
            }
        } else if SCROLL_TIMER_ACTIVE.swap(false, Ordering::SeqCst) {
            let _ = KillTimer(Some(ctl), TIMER_SCROLL);
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::{thread, time::Duration};
    use windows::Win32::Foundation::RECT;

    #[test]
    #[ignore = "briefly draws a test line in an interactive Explorer session"]
    fn explorer_paints_inside_taskbar_and_detaches() {
        let worker = thread::spawn(run);
        {
            let mut s = SHARED.lock();
            s.text = "RustMusic".into();
            s.fill = Some(500);
        }
        let first = enable(true, true);
        thread::sleep(Duration::from_millis(200));
        let mut visible = 0;
        let mut outside = false;
        unsafe {
            for &(tray, lyric) in LYRIC_WINDOWS.lock().iter() {
                let hwnd = HWND(lyric as *mut _);
                if !windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd).as_bool() {
                    continue;
                }
                let (mut parent, mut child) = (RECT::default(), RECT::default());
                if GetWindowRect(HWND(tray as *mut _), &mut parent).is_ok()
                    && GetWindowRect(hwnd, &mut child).is_ok()
                {
                    visible += 1;
                    outside |= child.left < parent.left
                        || child.top < parent.top
                        || child.right > parent.right
                        || child.bottom > parent.bottom;
                }
            }
        }
        enable(false, false).unwrap();
        for _ in 0..50 {
            if LYRIC_WINDOWS.lock().is_empty() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let h = CTL_HWND.load(Ordering::Acquire);
        if h != 0 {
            unsafe {
                let _ = PostMessageW(
                    Some(HWND(h as *mut _)),
                    windows::Win32::UI::WindowsAndMessaging::WM_QUIT,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
        worker.join().unwrap();
        first.unwrap();
        eprintln!("{visible} taskbars painted");
        assert!(visible > 0 && !outside);
        assert!(LYRIC_WINDOWS.lock().is_empty());
    }
}
