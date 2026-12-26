//! 单轴布局。记住用户选择的相对中心，避让图标只影响本次显示。
use super::*;
use std::{cell::RefCell, collections::HashMap};
use tauri::Manager;

thread_local! {
    static SAVED: RefCell<HashMap<String, Option<i32>>> = RefCell::new(HashMap::new());
}

fn key(device: &str) -> String {
    format!("taskbar_lyric_position:{device}")
}

pub(super) unsafe fn preferred(tray: HWND, length: i32) -> Option<i32> {
    let device = monitor_device_of(tray)?;
    SAVED.with(|map| {
        let mut map = map.borrow_mut();
        let value = map.entry(device.clone()).or_insert_with(|| {
            let state = APP.get()?.try_state::<crate::AppState>()?;
            let setting = crate::db::get_setting(&state.db.lock(), &key(&device))?;
            setting
                .parse::<i32>()
                .ok()
                .filter(|v| (0..=10000).contains(v))
        });
        value.map(|bp| (bp * length + 5000) / 10000)
    })
}

pub(super) unsafe fn save(tray: HWND, center: Option<(i32, i32)>) {
    let Some(device) = monitor_device_of(tray) else {
        return;
    };
    let value = center.map(|(px, length)| fraction(px, length));
    SAVED.with(|map| map.borrow_mut().insert(device.clone(), value));
    if let Some(state) = APP.get().and_then(|a| a.try_state::<crate::AppState>()) {
        let setting = value.map(|bp| bp.to_string()).unwrap_or_default();
        crate::db::set_setting(&state.db.lock(), &key(&device), &setting);
    }
}

fn fraction(center: i32, length: i32) -> i32 {
    let length = length.max(1);
    (center.clamp(0, length) * 10000 + length / 2) / length
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Slot {
    start: i32,
    end: i32,
    center: Option<i32>,
}

impl Slot {
    // 拖回自动停靠点时解除固定，之后短句和长句都保持原来的尾端对齐。
    pub fn at_home(self, center: i32, size: i32) -> bool {
        let size = size.min(self.length());
        center + (size + 1) / 2 >= self.end - 8
    }

    pub fn length(self) -> i32 {
        self.end - self.start
    }

    pub fn origin(self, size: i32) -> i32 {
        let last = (self.end - size).max(self.start);
        self.center
            .map_or(last, |c| (c - size / 2).clamp(self.start, last))
    }
}

/// occupied 已按起点排序。优先留足六个按钮，拥挤时缩小间距。
pub(super) fn choose(
    start: i32,
    end: i32,
    center: Option<i32>,
    occupied: &[(i32, i32)],
    gap: i32,
    normal: i32,
) -> Option<Slot> {
    let mut cursor = start;
    let mut best = None;
    let mut score = (true, i32::MAX);
    for &(left, right) in occupied
        .iter()
        .chain(std::iter::once(&(end + gap, end + gap)))
    {
        let slot = Slot {
            start: cursor,
            end: (left - gap).min(end),
            center,
        };
        let size = slot.length();
        if size >= controls::COUNT as i32 * 14 {
            let extent = normal.min(size);
            let distance = (slot.origin(extent) + extent / 2 - center.unwrap_or(end)).abs();
            let next = (size < normal, distance);
            if next < score {
                score = next;
                best = Some(slot);
            }
        }
        cursor = cursor.max(right + gap);
        if cursor >= end {
            break;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_space_is_continuous_and_scales() {
        let slot = choose(4, 900, Some(370), &[], 4, 144).unwrap();
        assert_eq!(slot.origin(160), 290);
        assert_eq!(slot.origin(40), 350);
        assert_eq!(fraction(370, 1000), 3700);
        assert_eq!(fraction(740, 2000), 3700);
        assert_eq!(fraction(-50, 1000), 0);
        assert_eq!(fraction(1500, 1000), 10000);
    }
    #[test]
    fn avoids_overlaps_and_restores_trailing_default() {
        let icons = [(0, 60), (350, 480), (400, 620), (860, 1000)];
        let pick = |c| choose(4, 900, c, &icons, 4, 144).unwrap();
        assert_eq!(pick(None).origin(160), 696);
        assert_eq!(pick(Some(390)).origin(160), 186);
        assert_eq!(pick(Some(540)).origin(160), 624);
        assert_eq!(pick(Some(0)).origin(160), 64);
    }
    #[test]
    fn drag_back_restores_default_for_long_and_short_lines() {
        let home = choose(4, 900, None, &[(400, 600)], 4, 144).unwrap();
        assert!(!home.at_home(810, 160));
        assert!(home.at_home(820, 160));
        assert!(home.at_home(950, 160));
        assert_eq!(home.origin(35), 865);
        assert_eq!(home.origin(240), 660);
    }

    #[test]
    fn crowded_bar_compacts_or_waits_for_space() {
        assert_eq!(
            choose(4, 900, None, &[(0, 796)], 4, 144).unwrap().length(),
            100
        );
        assert_eq!(choose(4, 900, None, &[(0, 860)], 4, 144), None);
    }
}
