use super::*;
use std::cell::Cell;
use windows::Win32::Foundation::{POINT, RECT};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetCapture, ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE,
    TRACKMOUSEEVENT, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetCursorPos, GetSystemMetrics, LoadCursorW, SetCursor, IDC_HAND, IDC_SIZEALL,
    SM_SWAPBUTTON, WM_CANCELMODE, WM_CAPTURECHANGED, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE,
    WM_SETCURSOR,
};

const WM_MOUSELEAVE: u32 = 0x02a3;
const DRAG_TIMER: usize = 3;
const ACTIONS: [&str; 5] = [
    "prev",
    "toggle",
    "next",
    "taskbar_cycle_mode",
    "dlyrics_popout",
];
pub(super) const MOVE: usize = ACTIONS.len();
pub(super) const COUNT: usize = MOVE + 1;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Bar {
    pub vertical: bool,
    pub width: i32,
    pub height: i32,
    pub hot: usize,
}

impl Bar {
    fn new(w: i32, h: i32, vertical: bool) -> Self {
        let length = if vertical {
            h.max(w * COUNT as i32)
        } else {
            w.max(h * COUNT as i32)
        };
        Self {
            vertical,
            width: if vertical { w } else { length },
            height: if vertical { length } else { h },
            hot: 0,
        }
    }

    pub fn fit(mut self, space: i32) -> Self {
        if self.vertical {
            self.height = self.height.min(space);
        } else {
            self.width = self.width.min(space);
        }
        self
    }

    fn hit(self, x: i32, y: i32) -> usize {
        let (p, length) = if self.vertical {
            (y, self.height)
        } else {
            (x, self.width)
        };
        (p * COUNT as i32 / length.max(1)).clamp(0, MOVE as i32) as usize
    }

    pub fn center(self, index: usize) -> (i32, i32) {
        let axis = |len| len * (2 * index as i32 + 1) / (2 * COUNT as i32);
        if self.vertical {
            (self.width / 2, axis(self.height))
        } else {
            (axis(self.width), self.height / 2)
        }
    }

    pub fn icon_size(self) -> i32 {
        let cell = if self.vertical {
            self.height
        } else {
            self.width
        } / COUNT as i32;
        (self.width.min(self.height) * 3 / 5)
            .clamp(12, 22)
            .min((cell - 2).max(1))
    }
}

#[derive(Clone, Copy)]
struct Drag {
    initial_pointer: i32,
    initial_center: i32,
    center: i32,
}

impl Drag {
    fn target(self, pointer: i32, length: i32) -> i32 {
        (self.initial_center + pointer - self.initial_pointer).clamp(0, length.max(0))
    }
}

#[derive(Clone, Copy)]
struct Hover {
    hwnd: HWND,
    bar: Bar,
    down: Option<usize>,
    drag: Option<Drag>,
}

thread_local! {
    static HOVER: Cell<Option<Hover>> = const { Cell::new(None) };
}

pub(super) fn active(hwnd: HWND) -> Option<Bar> {
    HOVER.get().filter(|h| h.hwnd == hwnd).map(|h| h.bar)
}

pub(super) fn dragging(hwnd: HWND) -> Option<i32> {
    HOVER
        .get()
        .filter(|h| h.hwnd == hwnd)?
        .drag
        .map(|d| d.center)
}

unsafe fn clear(hwnd: HWND) {
    HOVER.set(None);
    tooltip::hide(hwnd);
    let _ = KillTimer(Some(hwnd), DRAG_TIMER);
    if GetCapture() == hwnd {
        let _ = ReleaseCapture();
    }
    wake_render();
}

unsafe fn pointer(vertical: bool, tray: &RECT) -> Option<i32> {
    let mut p = POINT::default();
    GetCursorPos(&mut p).ok()?;
    Some(if vertical {
        p.y - tray.top
    } else {
        p.x - tray.left
    })
}

unsafe fn drag_event(mut state: Hover, mut drag: Drag, msg: u32, wp: WPARAM) -> bool {
    let hwnd = state.hwnd;
    let tick = msg == WM_TIMER && wp.0 == DRAG_TIMER;
    if matches!(msg, WM_CAPTURECHANGED | WM_CANCELMODE | WM_DESTROY)
        || (tick && GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0)
    {
        clear(hwnd);
        return false;
    }
    if !tick && !matches!(msg, WM_MOUSEMOVE | WM_LBUTTONUP) {
        return true;
    }
    let tray = GetAncestor(hwnd, GA_PARENT);
    let mut rect = RECT::default();
    if GetWindowRect(tray, &mut rect).is_err() {
        clear(hwnd);
        return true;
    }
    let len = if state.bar.vertical {
        rect.bottom - rect.top
    } else {
        rect.right - rect.left
    };
    let Some(p) = pointer(state.bar.vertical, &rect) else {
        clear(hwnd);
        return true;
    };
    let center = drag.target(p, len);
    // WS_EX_NOACTIVATE 窗口的鼠标捕获有前台限制。拖动期间用短定时器补足移出后的抬键。
    let button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    if msg == WM_LBUTTONUP || (tick && GetAsyncKeyState(button.0 as i32) >= 0) {
        clear(hwnd);
        if (p - drag.initial_pointer).abs() >= 3 {
            let size = if state.bar.vertical {
                state.bar.height
            } else {
                state.bar.width
            };
            let home = render::default_slot(tray, &rect);
            let snapped = home.is_some_and(|slot| slot.at_home(center, size));
            position::save(tray, (!snapped).then_some((center, len)));
        }
    } else if drag.center != center {
        drag.center = center;
        state.drag = Some(drag);
        HOVER.set(Some(state));
        wake_render();
    }
    true
}

pub(super) unsafe fn handle(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> bool {
    let previous = HOVER.get().filter(|h| h.hwnd == hwnd);
    if msg == WM_SETCURSOR {
        let icon = if previous.is_some_and(|s| s.bar.hot == MOVE) {
            IDC_SIZEALL
        } else {
            IDC_HAND
        };
        if let Ok(cursor) = LoadCursorW(None, icon) {
            SetCursor(Some(cursor));
        }
        return true;
    }
    if let Some(state) = previous {
        if let Some(drag) = state.drag {
            if matches!(
                msg,
                WM_MOUSELEAVE
                    | WM_CAPTURECHANGED
                    | WM_CANCELMODE
                    | WM_DESTROY
                    | WM_MOUSEMOVE
                    | WM_LBUTTONUP
                    | WM_TIMER
            ) {
                return drag_event(state, drag, msg, wp);
            }
        }
    }
    match msg {
        WM_MOUSELEAVE | WM_DESTROY => {
            if previous.is_some() {
                clear(hwnd);
            }
            return false;
        }
        WM_TIMER if wp.0 == tooltip::TIMER => {
            let _ = KillTimer(Some(hwnd), tooltip::TIMER);
            if let Some(h) = previous {
                let state = SHARED.lock().clone();
                tooltip::show(hwnd, h.bar, &state);
            }
            return true;
        }
        WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP => {}
        _ => return false,
    }
    if HOVER.get().is_some_and(|s| s.drag.is_some()) {
        return true;
    }
    let Some(slot) = render::last_slot(hwnd) else {
        return false;
    };
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect).is_err() {
        return false;
    }
    let tray = GetAncestor(hwnd, GA_PARENT);
    let mut state = if let Some(h) = previous {
        h
    } else {
        let mut track = TRACKMOUSEEVENT {
            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
            dwFlags: TME_LEAVE,
            hwndTrack: hwnd,
            ..Default::default()
        };
        if TrackMouseEvent(&mut track).is_err() {
            return false;
        }
        let mut bounds = RECT::default();
        let _ = GetClientRect(tray, &mut bounds);
        Hover {
            hwnd,
            bar: Bar::new(rect.right, rect.bottom, bounds.right < bounds.bottom),
            down: None,
            drag: None,
        }
    };
    state.bar = state.bar.fit(slot.length());
    // 以展开前后的实际左缘差修正第一次命中，包括居中和贴边的短句。
    let x = lp.0 as i16 as i32 + slot.origin(rect.right) - slot.origin(state.bar.width);
    let y = (lp.0 >> 16) as i16 as i32 + slot.origin(rect.bottom) - slot.origin(state.bar.height);
    let index = state.bar.hit(x, y);
    state.bar.hot = index;
    match msg {
        WM_LBUTTONDOWN if index == MOVE => {
            let mut bounds = RECT::default();
            if GetWindowRect(tray, &mut bounds).is_err() {
                return true;
            }
            let Some(p) = pointer(state.bar.vertical, &bounds) else {
                return true;
            };
            let size = if state.bar.vertical {
                state.bar.height
            } else {
                state.bar.width
            };
            let center = slot.origin(size) + size / 2;
            state.drag = Some(Drag {
                initial_pointer: p,
                initial_center: center,
                center,
            });
            tooltip::hide(hwnd);
            HOVER.set(Some(state));
            let _ = SetTimer(Some(hwnd), DRAG_TIMER, 16, None);
            SetCapture(hwnd);
            zone::refresh(tray, bounds);
            return true;
        }
        WM_LBUTTONDOWN => state.down = Some(index),
        WM_LBUTTONUP => {
            if state.down.take() == Some(index) {
                if let (Some(app), Some(action)) = (APP.get(), ACTIONS.get(index)) {
                    crate::media_control::dispatch(app, action, None);
                }
            }
        }
        _ => {}
    }
    HOVER.set(Some(state));
    if previous.map(|h| h.bar) != Some(state.bar) {
        tooltip::hide(hwnd);
        let _ = SetTimer(Some(hwnd), tooltip::TIMER, 320, None);
        wake_render();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drag_keeps_grab_offset_and_clamps_outside_monitor() {
        let drag = Drag {
            initial_pointer: 280,
            initial_center: 200,
            center: 200,
        };
        assert_eq!(drag.target(280, 1000), 200);
        assert_eq!(drag.target(500, 1000), 420);
        assert_eq!(drag.target(-100, 1000), 0);
        assert_eq!(drag.target(1200, 1000), 1000);
    }
    #[test]
    fn all_six_targets_match_rendered_centers() {
        for vertical in [false, true] {
            for space in [91, 180, 320] {
                let bar = Bar::new(30, 30, vertical).fit(space);
                for i in 0..COUNT {
                    let (x, y) = bar.center(i);
                    assert_eq!(bar.hit(x, y), i);
                }
            }
        }
        assert_eq!(MOVE, 5);
    }
}
