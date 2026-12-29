//! Measure Explorer on a worker. Never call UI Automation from a window proc.
use super::*;
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::RECT;
use windows::Win32::System::Com::*;
use windows::Win32::UI::Accessibility::*;

type Span = (i32, i32);
struct Snapshot {
    rect: RECT,
    updated: Instant,
    occupied: Vec<Span>,
}
static ZONES: LazyLock<Mutex<HashMap<isize, Snapshot>>> = LazyLock::new(Default::default);
static BUSY: AtomicBool = AtomicBool::new(false);

pub(super) unsafe fn prune_dead_zones() {
    ZONES
        .lock()
        .retain(|h, _| IsWindow(Some(HWND(*h as *mut _))).as_bool());
}

unsafe fn measure(uia: &IUIAutomation, tray: HWND, rect: RECT) -> windows::core::Result<Vec<Span>> {
    let root = uia.ElementFromHandle(tray)?;
    let req = uia.CreateCacheRequest()?;
    for prop in [
        UIA_BoundingRectanglePropertyId,
        UIA_ControlTypePropertyId,
        UIA_IsOffscreenPropertyId,
    ] {
        req.AddProperty(prop)?;
    }
    let items = root.FindAllBuildCache(TreeScope_Descendants, &uia.CreateTrueCondition()?, &req)?;
    let vertical = rect.bottom - rect.top > rect.right - rect.left;
    let mut spans = Vec::new();
    for i in 0..items.Length()? {
        let Ok(item) = items.GetElement(i) else {
            continue;
        };
        let Ok(kind) = item.CachedControlType() else {
            continue;
        };
        if ![
            UIA_ButtonControlTypeId,
            UIA_ListItemControlTypeId,
            UIA_EditControlTypeId,
            UIA_CheckBoxControlTypeId,
            UIA_RadioButtonControlTypeId,
            UIA_MenuItemControlTypeId,
            UIA_TabItemControlTypeId,
            UIA_SplitButtonControlTypeId,
            UIA_HyperlinkControlTypeId,
            UIA_ComboBoxControlTypeId,
        ]
        .contains(&kind)
            || item.CachedIsOffscreen().is_ok_and(|v| v.as_bool())
        {
            continue;
        }
        let Ok(r) = item.CachedBoundingRectangle() else {
            continue;
        };
        if r.top >= rect.bottom
            || r.bottom <= rect.top
            || r.right <= rect.left
            || r.left >= rect.right
        {
            continue;
        }
        spans.push(if vertical {
            (r.top - rect.top, r.bottom - rect.top)
        } else {
            (r.left - rect.left, r.right - rect.left)
        });
    }
    spans.sort_unstable();
    Ok(spans)
}

unsafe fn refresh() {
    if BUSY.swap(true, Ordering::AcqRel) {
        return;
    }
    if std::thread::Builder::new()
        .name("taskbar-space".into())
        .spawn(|| unsafe {
            let mut measured = false;
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() {
                if let Ok(uia) =
                    CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                {
                    for tray in enum_taskbars() {
                        let mut rect = RECT::default();
                        if GetWindowRect(tray, &mut rect).is_err() {
                            continue;
                        }
                        measured = true;
                        let occupied = measure(&uia, tray, rect).unwrap_or_default();
                        ZONES.lock().insert(
                            tray.0 as isize,
                            Snapshot {
                                rect,
                                updated: Instant::now(),
                                occupied,
                            },
                        );
                    }
                }
                CoUninitialize();
            }
            BUSY.store(false, Ordering::Release);
            if measured {
                wake_render();
            }
        })
        .is_err()
    {
        BUSY.store(false, Ordering::Release);
    }
}

// Prefer a full-width strip. A saved centre is projected onto the nearest
// free interval, so a new pinned app never permanently changes the preference.
fn choose(spans: &[Span], end: i32, unit: i32, centre: Option<i32>) -> Option<Span> {
    let margin = render::scale(unit, 6);
    let min = render::scale(unit, transport::STRIP.len() as i32 * 18);
    let ideal = render::scale(unit, 296);
    let mut start = margin;
    let mut best = None;
    for (left, right) in spans.iter().copied().chain([(end, end)]) {
        let stop = left.min(end) - margin;
        let size = (stop - start).min(ideal);
        if size >= min {
            let x = centre.map_or(stop - size, |c| (c - size / 2).clamp(start, stop - size));
            let dist = centre.map_or(end - stop, |c| (x + size / 2 - c).abs());
            let score = if centre.is_some() {
                (dist, -size)
            } else {
                (-size, dist)
            };
            if best.is_none_or(|(prev, _)| score < prev) {
                best = Some((score, (x, size)));
            }
        }
        start = start.max(right + margin);
        if start >= end {
            break;
        }
    }
    best.map(|(_, v)| v)
}

pub(super) unsafe fn place(tray: HWND, rect: RECT, unit: i32, centre: Option<i32>) -> Option<Span> {
    let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
    let mut end = w.max(h) - render::scale(unit, 96);
    if let Some(handle) = find_tray_notify(tray) {
        let mut r = RECT::default();
        if GetWindowRect(handle, &mut r).is_ok() {
            end = if w > h {
                r.left - rect.left
            } else {
                r.top - rect.top
            };
        }
    }
    let zones = ZONES.lock();
    let snap = zones.get(&(tray.0 as isize)).filter(|s| s.rect == rect);
    if snap.is_none_or(|s| s.updated.elapsed() > Duration::from_millis(1300)) {
        refresh();
    }
    let snap = snap?;
    if snap.occupied.is_empty() || snap.updated.elapsed() > Duration::from_secs(6) {
        return None;
    }
    choose(&snap.occupied, end, unit, centre)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an interactive Windows Explorer session"]
    fn explorer_reports_taskbar_controls() {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
            let uia =
                CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                    .unwrap();
            let bars = enum_taskbars();
            assert!(!bars.is_empty());
            for bar in bars {
                let mut rect = RECT::default();
                GetWindowRect(bar, &mut rect).unwrap();
                let spans = measure(&uia, bar, rect).unwrap();
                let length = (rect.right - rect.left).max(rect.bottom - rect.top);
                eprintln!(
                    "{} controls. Free space: {:?}",
                    spans.len(),
                    choose(&spans, length - 96, 48, None)
                );
                assert!(!spans.is_empty());
            }
            drop(uia);
            CoUninitialize();
        }
    }

    #[test]
    fn placement_avoids_overlapping_icons_and_tray() {
        let spans = [(0, 80), (400, 470), (450, 535), (900, 980)];
        assert_eq!(choose(&spans, 1060, 48, None), Some((598, 296)));
        assert_eq!(choose(&spans, 1060, 48, Some(120)), Some((86, 296)));
        assert_eq!(choose(&spans, 395, 48, None), Some((93, 296)));
        assert_eq!(choose(&[(0, 870)], 960, 48, None), None);
        assert_eq!(choose(&[(0, 870)], 1060, 48, None), Some((876, 178)));
    }
}
