//! 嵌入 Explorer 的歌词窗口不能依赖 WebView 的 title。提示独立置顶，不获取焦点。
use super::*;
use crate::i18n::pick;
use std::cell::Cell;
use windows::core::PWSTR;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::UI::{
    Controls::{TOOLTIPS_CLASSW, TTF_ABSOLUTE, TTF_TRACK, TTF_TRANSPARENT, TTM_ADDTOOLW,
        TTM_TRACKACTIVATE, TTM_TRACKPOSITION, TTS_ALWAYSTIP, TTS_NOPREFIX, TTTOOLINFOW},
    HiDpi::GetDpiForWindow,
    WindowsAndMessaging::{SendMessageW, WS_EX_TOPMOST, WS_EX_TRANSPARENT},
};

pub(super) const TIMER: usize = 2;

#[derive(Clone, Copy)]
struct Tip {
    owner: HWND,
    window: HWND,
    label: PCWSTR,
}

thread_local! {
    static TIP: Cell<Option<Tip>> = const { Cell::new(None) };
}

fn label(index: usize, playing: bool, mode: Mode) -> PCWSTR {
    match index {
        0 => pick(w!("上一首"), w!("Previous")),
        1 if playing => pick(w!("暂停"), w!("Pause")),
        1 => pick(w!("播放"), w!("Play")),
        2 => pick(w!("下一首"), w!("Next")),
        3 => match mode {
            Mode::Order => pick(w!("播放模式 · 关闭循环"), w!("Playback mode · Repeat off")),
            Mode::Repeat => pick(w!("播放模式 · 列表循环"), w!("Playback mode · Repeat all")),
            Mode::Single => pick(w!("播放模式 · 单曲循环"), w!("Playback mode · Repeat one")),
            Mode::Shuffle => pick(w!("播放模式 · 列表随机"), w!("Playback mode · Shuffle")),
        },
        controls::MOVE => pick(w!("按住拖动歌词"), w!("Hold and drag to move lyrics")),
        _ => pick(w!("弹出为悬浮歌词"), w!("Pop out floating lyrics")),
    }
}

pub(super) unsafe fn hide(hwnd: HWND) {
    let _ = KillTimer(Some(hwnd), TIMER);
    if let Some(t) = TIP.get().filter(|t| t.owner == hwnd) {
        TIP.set(None);
        let _ = DestroyWindow(t.window);
    }
}

pub(super) unsafe fn sync(hwnd: HWND, state: &Shared) {
    if let Some(t) = TIP.get().filter(|t| t.owner == hwnd) {
        if let Some(bar) = controls::active(hwnd) {
            if t.label != label(bar.hot, state.playing, state.mode) {
                show(hwnd, bar, state);
            }
        } else {
            hide(hwnd);
        }
    }
}

pub(super) unsafe fn show(hwnd: HWND, bar: controls::Bar, state: &Shared) {
    if let Some(old) = TIP.get() { hide(old.owner); }
    if !state.enabled { return; }
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() { return; }
    let Ok(window) = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT, TOOLTIPS_CLASSW, None,
        WS_POPUP | WINDOW_STYLE(TTS_ALWAYSTIP | TTS_NOPREFIX),
        0, 0, 0, 0, None, None, None, None,
    ) else { return };
    let text = label(bar.hot, state.playing, state.mode);
    let info = TTTOOLINFOW {
        // 仅使用 V2 字段。未加载 v6 清单的宿主会拒绝包含 lpReserved 的尺寸。
        cbSize: std::mem::offset_of!(TTTOOLINFOW, lpReserved) as u32,
        uFlags: TTF_TRACK | TTF_ABSOLUTE | TTF_TRANSPARENT,
        hwnd, uId: 1, lpszText: PWSTR(text.0.cast_mut()), ..Default::default()
    };
    let param = LPARAM(&info as *const _ as isize);
    if SendMessageW(window, TTM_ADDTOOLW, None, Some(param)).0 == 0 {
        let _ = DestroyWindow(window);
        return;
    }
    let position = |x: i32, y: i32| {
        let xy = (x as u16 as usize) | ((y as u16 as usize) << 16);
        SendMessageW(window, TTM_TRACKPOSITION, None, Some(LPARAM(xy as isize)));
    };
    position(rect.left, rect.top);
    SendMessageW(window, TTM_TRACKACTIVATE, Some(WPARAM(1)), Some(param));
    // 按系统实际字号定位，避开按钮并支持任务栏贴任意屏幕边缘。
    let mut size = RECT::default();
    let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    if GetWindowRect(window, &mut size).is_ok()
        && GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut monitor).as_bool()
    {
        let screen = monitor.rcMonitor;
        let gap = GetDpiForWindow(hwnd) as i32 / 12;
        let (w, h) = (size.right - size.left, size.bottom - size.top);
        let (cx, cy) = bar.center(bar.hot);
        let (x, y) = if bar.vertical {
            let x = if rect.left - gap - w >= screen.left { rect.left - gap - w } else { rect.right + gap };
            (x, rect.top + cy - h / 2)
        } else {
            let y = if rect.top - gap - h >= screen.top { rect.top - gap - h } else { rect.bottom + gap };
            (rect.left + cx - w / 2, y)
        };
        position(x.min(screen.right - w).max(screen.left), y.min(screen.bottom - h).max(screen.top));
    }
    TIP.set(Some(Tip { owner: hwnd, window, label: text }));
}
