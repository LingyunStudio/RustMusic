//! Native transport controls share geometry, labels and actions on both Windows surfaces.
use crate::i18n::{pick, Lang};
use windows::Win32::Foundation::COLORREF;

#[derive(Debug, Default, PartialEq, Eq, Clone, Copy)]
pub(super) enum Mode {
    #[default]
    Linear,
    Shuffle,
    All,
    One,
}

#[derive(PartialEq, Eq, Clone, Copy)]
pub(super) struct Playback {
    pub mode: Mode,
    pub playing: bool,
    pub desktop: bool,
    pub locked: bool,
    pub lang: Lang,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Key {
    Back,
    Toggle,
    Forward,
    Cycle,
    Detach,
    Volume,
    Queue,
    Grip,
    Lyrics,
}

use Key::*;
pub(super) const STRIP: [Key; 8] = [Grip, Back, Toggle, Forward, Cycle, Volume, Queue, Detach];
pub(super) const PEEK: [Key; 5] = [Back, Toggle, Forward, Cycle, Lyrics];

impl Key {
    pub fn trigger(self) {
        let command = match self {
            Back => "prev",
            Toggle => "toggle",
            Forward => "next",
            Cycle => "cycle_transport",
            Volume => "compact_volume",
            Queue => "compact_queue",
            Detach => "float_lyrics",
            Lyrics => "dlyrics_toggle",
            Grip => return,
        };
        if let Some(app) = super::APP.get() {
            crate::media_control::dispatch(app, command, None);
        }
    }

    pub fn label(self, p: Playback) -> &'static str {
        match self {
            Grip => pick(
                "拖动定位，Esc 取消，双击复位",
                "Drag to move, Esc to cancel, double-click to reset",
            ),
            Back => pick("上一首", "Previous"),
            Forward => pick("下一首", "Next"),
            Toggle if p.playing => pick("暂停", "Pause"),
            Toggle => pick("播放", "Play"),
            Volume => pick("音量 · 滚轮调节", "Volume · Scroll to adjust"),
            Queue => pick("播放列表", "Play queue"),
            Detach => pick("切换到悬浮歌词", "Move lyrics to desktop"),
            Lyrics if p.desktop && p.locked => pick("解锁悬浮歌词", "Unlock desktop lyrics"),
            Lyrics if p.desktop => pick("关闭悬浮歌词", "Hide desktop lyrics"),
            Lyrics => pick("显示悬浮歌词", "Show desktop lyrics"),
            Cycle => match p.mode {
                Mode::Linear => pick("顺序播放", "In order"),
                Mode::One => pick("单曲循环", "Repeat track"),
                Mode::All => pick("列表循环", "Repeat queue"),
                Mode::Shuffle => pick("随机播放", "Shuffle"),
            },
        }
    }

    pub fn highlighted(self, p: Playback) -> bool {
        (self == Lyrics && p.desktop) || (self == Cycle && p.mode != Mode::Linear)
    }

    // Paths in a 20×20 design grid. Rasterize a stroke by distance to the
    // nearest segment, so both DIB surfaces have the same antialiased symbols.
    fn paths(self, p: Playback) -> &'static [&'static [(i8, i8)]] {
        match self {
            Grip => &[
                &[(7, 5), (7, 5)],
                &[(7, 10), (7, 10)],
                &[(7, 15), (7, 15)],
                &[(13, 5), (13, 5)],
                &[(13, 10), (13, 10)],
                &[(13, 15), (13, 15)],
            ],
            Back => &[&[(4, 4), (4, 16)], &[(16, 4), (7, 10), (16, 16), (16, 4)]],
            Forward => &[&[(16, 4), (16, 16)], &[(4, 4), (13, 10), (4, 16), (4, 4)]],
            Toggle if p.playing => &[&[(7, 4), (7, 16)], &[(13, 4), (13, 16)]],
            Toggle => &[&[(5, 3), (16, 10), (5, 17), (5, 3)]],
            Volume => &[
                &[(3, 8), (6, 8), (10, 4), (10, 16), (6, 12), (3, 12), (3, 8)],
                &[(13, 7), (14, 9), (14, 11), (13, 13)],
                &[(16, 4), (18, 8), (18, 12), (16, 16)],
            ],
            Queue => &[
                &[(3, 5), (16, 5)],
                &[(3, 10), (9, 10)],
                &[(3, 15), (8, 15)],
                &[(13, 10), (18, 13), (13, 16), (13, 10)],
            ],
            // A monitor with a line of captions, distinct from an external link.
            Detach => &[
                &[
                    (3, 3),
                    (17, 3),
                    (18, 4),
                    (18, 13),
                    (17, 14),
                    (3, 14),
                    (2, 13),
                    (2, 4),
                    (3, 3),
                ],
                &[(5, 10), (8, 10)],
                &[(11, 10), (15, 10)],
                &[(10, 14), (10, 17)],
                &[(6, 17), (14, 17)],
            ],
            Lyrics => &[
                &[
                    (3, 4),
                    (17, 4),
                    (17, 15),
                    (11, 15),
                    (7, 18),
                    (7, 15),
                    (3, 15),
                    (3, 4),
                ],
                &[(6, 8), (14, 8)],
                &[(6, 11), (11, 11)],
            ],
            Cycle => match p.mode {
                Mode::Linear => &[
                    &[(3, 5), (12, 5)],
                    &[(3, 10), (10, 10)],
                    &[(3, 15), (8, 15)],
                    &[(12, 9), (17, 13), (12, 17)],
                ],
                Mode::Shuffle => &[
                    &[(2, 5), (5, 5), (14, 15), (18, 15)],
                    &[(2, 15), (5, 15), (8, 12)],
                    &[(12, 8), (14, 5), (18, 5)],
                    &[(16, 3), (18, 5), (16, 7)],
                    &[(16, 13), (18, 15), (16, 17)],
                ],
                Mode::All => &[
                    &[(3, 10), (3, 7), (5, 5), (16, 5)],
                    &[(14, 2), (17, 5), (14, 8)],
                    &[(17, 10), (17, 13), (15, 15), (4, 15)],
                    &[(6, 12), (3, 15), (6, 18)],
                ],
                Mode::One => &[
                    &[(3, 10), (3, 7), (5, 5), (16, 5)],
                    &[(14, 2), (17, 5), (14, 8)],
                    &[(17, 10), (17, 13), (15, 15), (4, 15)],
                    &[(6, 12), (3, 15), (6, 18)],
                    &[(8, 9), (10, 8), (10, 12)],
                ],
            },
        }
    }

    pub fn paint(self, p: Playback, rgb: COLORREF, size: i32, mut put: impl FnMut(i32, i32, u32)) {
        let scale = size as f32 / 20.;
        let stroke = match self {
            Grip => 1.45,
            Toggle if p.playing => 1.65,
            _ => 1.0,
        };
        for path in self.paths(p) {
            for pair in path.windows(2) {
                let [(x, y), (u, v)] =
                    [pair[0], pair[1]].map(|(x, y)| (x as f32 * scale, y as f32 * scale));
                let (dx, dy) = (u - x, v - y);
                let len2 = (dx * dx + dy * dy).max(0.01);
                let pad = scale * stroke + 0.5;
                for j in
                    ((y.min(v) - pad) as i32).max(0)..((y.max(v) + pad).ceil() as i32).min(size)
                {
                    for i in
                        ((x.min(u) - pad) as i32).max(0)..((x.max(u) + pad).ceil() as i32).min(size)
                    {
                        let (a, b) = (i as f32 + 0.5 - x, j as f32 + 0.5 - y);
                        let t = ((a * dx + b * dy) / len2).clamp(0., 1.);
                        let alpha =
                            ((pad - (a - t * dx).hypot(b - t * dy)).clamp(0., 1.) * 255.) as u32;
                        if alpha > 0 {
                            let [r, g, b, _] = rgb.0.to_le_bytes();
                            let premul = |v: u8| (v as u32 * alpha / 255) as u8;
                            put(
                                i,
                                j,
                                u32::from_be_bytes([alpha as u8, premul(r), premul(g), premul(b)]),
                            );
                        }
                    }
                }
            }
        }
    }
}
