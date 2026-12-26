//! 只读取任务栏控件的边界。UIA 可能阻塞，后台批量获取，渲染线程只读缓存。
use super::*;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::RECT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::*;

type Spans = Vec<(i32, i32)>;
struct Sample {
    rect: RECT,
    at: Instant,
    spans: Spans,
}

static CACHE: std::sync::LazyLock<Mutex<HashMap<isize, Sample>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static BUSY: AtomicBool = AtomicBool::new(false);

pub(super) unsafe fn prune_dead_zones() {
    CACHE
        .lock()
        .retain(|&h, _| IsWindow(Some(HWND(h as *mut _))).as_bool());
}

pub(super) fn occupied(tray: HWND, rect: RECT) -> Spans {
    let cache = CACHE.lock();
    let sample = cache.get(&(tray.0 as isize)).filter(|s| s.rect == rect);
    if !sample.is_some_and(|s| {
        s.at.elapsed() < Duration::from_secs(if s.spans.is_empty() { 20 } else { 5 })
    }) {
        refresh(tray, rect);
    }
    sample.map(|s| s.spans.clone()).unwrap_or_default()
}

pub(super) fn refresh(tray: HWND, rect: RECT) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let key = tray.0 as isize;
    let spawned = std::thread::Builder::new()
        .name("taskbar-lyric-zone".into())
        .spawn(move || unsafe {
            let spans = measure(HWND(key as *mut _), &rect);
            let mut cache = CACHE.lock();
            // 短暂失败时保留同一布局的上次结果。
            if let Some(s) = cache
                .get_mut(&key)
                .filter(|s| s.rect == rect && spans.is_none())
            {
                s.at = Instant::now();
            } else {
                cache.insert(
                    key,
                    Sample {
                        rect,
                        at: Instant::now(),
                        spans: spans.unwrap_or_default(),
                    },
                );
            }
            drop(cache);
            BUSY.store(false, Ordering::SeqCst);
            wake_render();
        });
    if spawned.is_err() {
        BUSY.store(false, Ordering::SeqCst);
    }
}

unsafe fn measure(tray: HWND, rect: &RECT) -> Option<Spans> {
    CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
    let res = (|| {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let root = automation.ElementFromHandle(tray).ok()?;
        let cond = automation.CreateTrueCondition().ok()?;
        let request = automation.CreateCacheRequest().ok()?;
        for id in [
            UIA_BoundingRectanglePropertyId,
            UIA_ControlTypePropertyId,
            UIA_NativeWindowHandlePropertyId,
            UIA_IsOffscreenPropertyId,
        ] {
            request.AddProperty(id).ok()?;
        }
        let all = root
            .FindAllBuildCache(TreeScope_Descendants, &cond, &request)
            .ok()?;
        let vertical = rect.right - rect.left < rect.bottom - rect.top;
        let ours: Vec<isize> = LYRIC_WINDOWS.lock().iter().map(|(_, l)| *l).collect();
        let mut spans = Vec::new();
        for i in 0..all.Length().ok()? {
            let Ok(e) = all.GetElement(i) else { continue };
            let Ok(kind) = e.CachedControlType() else {
                continue;
            };
            if ![
                UIA_ButtonControlTypeId,
                UIA_ListItemControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_EditControlTypeId,
                UIA_SplitButtonControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_ComboBoxControlTypeId,
            ]
            .contains(&kind)
            {
                continue;
            }
            if e.CachedIsOffscreen().is_ok_and(|off| off.as_bool())
                || e.CachedNativeWindowHandle()
                    .is_ok_and(|h| ours.contains(&(h.0 as isize)))
            {
                continue;
            }
            let Ok(r) = e.CachedBoundingRectangle() else {
                continue;
            };
            if r.right <= r.left
                || r.bottom <= r.top
                || r.right <= rect.left
                || r.left >= rect.right
                || r.bottom <= rect.top
                || r.top >= rect.bottom
            {
                continue;
            }
            let span = if vertical {
                (r.top - rect.top, r.bottom - rect.top)
            } else {
                (r.left - rect.left, r.right - rect.left)
            };
            spans.push(span);
        }
        spans.sort_unstable();
        spans.dedup();
        Some(spans)
    })();
    CoUninitialize();
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn inspect_taskbar_bounds() {
        unsafe {
            let trays = enum_taskbars();
            assert!(!trays.is_empty());
            for tray in trays {
                let mut rect = RECT::default();
                GetWindowRect(tray, &mut rect).unwrap();
                let spans = measure(tray, &rect).unwrap();
                println!("taskbar {:?} occupied {:?}", rect, spans);
                let length = (rect.right - rect.left).max(rect.bottom - rect.top);
                for center in [None, Some(0), Some(length / 2), Some(length)] {
                    if let Some(slot) = position::choose(4, length - 8, center, &spans, 4, 132) {
                        let size = slot.length().min(180);
                        let x = slot.origin(size);
                        assert!(spans.iter().all(|&(a, b)| x >= b || x + size <= a));
                        println!("requested {:?}, placed {}..{}", center, x, x + size);
                    }
                }
            }
        }
    }
}
