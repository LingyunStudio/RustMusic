//! Interaction state lives on the overlay thread. The window never takes
//! focus, so poll during a drag even after the pointer leaves its bounds.
use super::{
    transport::{Key, STRIP},
    *,
};
use std::{cell::RefCell, collections::HashMap};
use tauri::Manager;
use windows::core::PWSTR;
use windows::Win32::{
    Foundation::{POINT, RECT},
    UI::{Controls::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const WATCH: usize = 2;
#[derive(Default)]
struct Pointer {
    hovered: Option<Key>,
    pressed: Option<Key>,
    drag: Option<i32>,
    offset: i32,
    changed: Option<std::time::Instant>,
    tip: Option<HWND>,
    caption: Vec<u16>,
}
thread_local! {
    static POINTERS: RefCell<HashMap<isize, Pointer>> = RefCell::new(HashMap::new());
    static POSITIONS: RefCell<HashMap<String, Option<i32>>> = RefCell::new(HashMap::new());
}
unsafe fn position(tray: HWND, save: Option<Option<i32>>) -> Option<i32> {
    let key = format!("lyrics.position.{}", monitor_device_of(tray)?);
    let state = APP.get()?.try_state::<crate::AppState>()?;
    POSITIONS.with_borrow_mut(|map| {
        let value = map.entry(key.clone()).or_insert_with(|| {
            crate::db::get_setting(&state.db.lock(), &key)?
                .parse::<i32>()
                .ok()
                .filter(|v| (0..=10000).contains(v))
        });
        if let Some(next) = save {
            *value = next;
            crate::db::set_setting(
                &state.db.lock(),
                &key,
                &next.map(|v| v.to_string()).unwrap_or_default(),
            );
        }
        *value
    })
}

pub(super) unsafe fn view(hwnd: HWND, tray: HWND, length: i32) -> (Option<Key>, Option<i32>) {
    let (key, drag) = POINTERS.with_borrow(|m| {
        m.get(&(hwnd.0 as isize))
            .map(|s| (s.hovered, s.drag))
            .unwrap_or_default()
    });
    (
        key,
        drag.or_else(|| position(tray, None))
            .map(|v| v * length / 10000),
    )
}

unsafe fn tooltip(hwnd: HWND, s: &mut Pointer, pt: POINT) {
    let Some(key) = s.hovered else { return };
    if s.tip.is_some()
        || s.pressed.is_some()
        || s.changed.is_none_or(|t| t.elapsed().as_millis() < 450)
    {
        return;
    }
    let Ok(tip) = CreateWindowExW(
        WS_EX_TOPMOST | WS_EX_NOACTIVATE,
        TOOLTIPS_CLASSW,
        None,
        WS_POPUP | WINDOW_STYLE(TTS_ALWAYSTIP | TTS_NOPREFIX),
        0,
        0,
        0,
        0,
        None,
        None,
        None,
        None,
    ) else {
        return;
    };
    s.caption = key
        .label(SHARED.lock().playback)
        .encode_utf16()
        .chain([0])
        .collect();
    let tool = TTTOOLINFOW {
        cbSize: std::mem::offset_of!(TTTOOLINFOW, lpReserved) as u32,
        uFlags: TTF_TRACK,
        hwnd,
        uId: 1,
        lpszText: PWSTR(s.caption.as_mut_ptr()),
        ..Default::default()
    };
    let lp = LPARAM((&tool as *const _) as isize);
    SendMessageW(tip, TTM_ADDTOOLW, None, Some(lp));
    SendMessageW(
        tip,
        TTM_TRACKPOSITION,
        None,
        Some(LPARAM(((pt.x & 65535) | ((pt.y - 40) << 16)) as isize)),
    );
    SendMessageW(tip, TTM_TRACKACTIVATE, Some(WPARAM(1)), Some(lp));
    s.tip = Some(tip);
}

pub(super) unsafe fn message(hwnd: HWND, msg: u32, w: WPARAM, _l: LPARAM) -> Option<LRESULT> {
    let id = hwnd.0 as isize;
    if msg == WM_DESTROY {
        if let Some(tip) = POINTERS
            .with_borrow_mut(|m| m.remove(&id))
            .and_then(|s| s.tip)
        {
            let _ = DestroyWindow(tip);
        }
        return None;
    }
    if msg == WM_MOUSEWHEEL {
        let volume =
            POINTERS.with_borrow(|m| m.get(&id).and_then(|s| s.hovered) == Some(Key::Volume));
        if volume {
            let delta = ((w.0 >> 16) as i16).signum();
            if let Some(app) = APP.get() {
                crate::media_control::dispatch(app, "compact_step", Some(delta as f64));
            }
            return Some(LRESULT(0));
        }
        return None;
    }
    if !matches!(
        msg,
        WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONDBLCLK | WM_LBUTTONUP | WM_TIMER | WM_SETCURSOR
    ) || (msg == WM_TIMER && w.0 != WATCH)
    {
        return None;
    }
    let tray = GetAncestor(hwnd, GA_PARENT);
    let (mut pt, mut r, mut bar) = (POINT::default(), RECT::default(), RECT::default());
    GetCursorPos(&mut pt).ok()?;
    GetWindowRect(hwnd, &mut r).ok()?;
    GetWindowRect(tray, &mut bar).ok()?;
    let vertical = bar.bottom - bar.top > bar.right - bar.left;
    let (at, start, len, base, total) = if vertical {
        (pt.y, r.top, r.bottom - r.top, bar.top, bar.bottom - bar.top)
    } else {
        (
            pt.x,
            r.left,
            r.right - r.left,
            bar.left,
            bar.right - bar.left,
        )
    };
    if len <= 0 || total <= 0 {
        return None;
    }
    let over = if (r.left..r.right).contains(&pt.x) && (r.top..r.bottom).contains(&pt.y) {
        STRIP
            .get(((at - start) * STRIP.len() as i32 / len) as usize)
            .copied()
    } else {
        None
    };
    let mut s = POINTERS
        .with_borrow_mut(|m| m.remove(&id))
        .unwrap_or_default();
    let before = (s.hovered, s.drag);
    let mut reset = false;
    match msg {
        WM_LBUTTONDBLCLK if over == Some(Key::Grip) => {
            reset = true;
            position(tray, Some(None));
        }
        WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => {
            if over == Some(Key::Show) {
                if let Some(app) = APP.get() {
                    crate::webview_suspend::prewarm_main_webview(app);
                }
            }
            s.pressed = over;
            s.offset = at - start - len / 2;
        }
        WM_LBUTTONUP => {
            if let Some(key) = s.pressed.take().filter(|k| Some(*k) == over) {
                key.trigger();
            }
            if let Some(value) = s.drag.take() {
                position(tray, Some(Some(value)));
            }
        }
        _ => {
            let button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                VK_RBUTTON
            } else {
                VK_LBUTTON
            };
            let escape = GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0;
            if escape || (msg == WM_TIMER && GetAsyncKeyState(button.0 as i32) >= 0) {
                if let Some(value) = s.drag.take().filter(|_| !escape) {
                    position(tray, Some(Some(value)));
                }
                s.pressed = None;
            } else if s.pressed == Some(Key::Grip)
                && (s.drag.is_some() || (at - start - len / 2 - s.offset).abs() > 3)
            {
                s.drag = Some((at - base - s.offset).clamp(0, total) * 10000 / total);
            }
        }
    }
    s.hovered = if s.drag.is_some() {
        Some(Key::Grip)
    } else {
        over
    };
    if before != (s.hovered, s.drag) || reset || s.pressed.is_some() || msg == WM_LBUTTONUP {
        if let Some(tip) = s.tip.take() {
            let _ = DestroyWindow(tip);
        }
        s.changed = Some(std::time::Instant::now());
        wake_render();
    }
    if let Some(key) = s.hovered {
        let cursor = if key == Key::Grip {
            IDC_SIZEALL
        } else {
            IDC_HAND
        };
        SetCursor(LoadCursorW(None, cursor).ok());
        tooltip(hwnd, &mut s, pt);
    }
    if s.hovered.is_some() || s.pressed.is_some() {
        if msg != WM_TIMER {
            SetTimer(Some(hwnd), WATCH, 40, None);
        }
        POINTERS.with_borrow_mut(|m| m.insert(id, s));
    } else {
        let _ = KillTimer(Some(hwnd), WATCH);
    }
    Some(LRESULT(1))
}
