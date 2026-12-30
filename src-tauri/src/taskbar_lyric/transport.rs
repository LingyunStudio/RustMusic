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
    Show,
}

use Key::*;
pub(super) const STRIP: [Key; 8] = [Grip, Back, Toggle, Forward, Volume, Queue, Detach, Show];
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
            Show => "show",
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
            Show => pick("显示主界面", "Show main window"),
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

    // Vector icons live on a 24×24 design canvas (matching Lucide proportions)
    // and evaluate an analytic 2D signed distance field (negative = inside).
    fn sdf(self, p: Playback, pt: [f32; 2], hw: f32) -> f32 {
        let [x, y] = pt;
        match self {
            Grip => {
                let mut d = f32::MAX;
                for gx in [9.35, 14.65] {
                    for gy in [6.5, 12.0, 17.5] {
                        d = d.min(sd_circle(pt, [gx, gy], 1.26));
                    }
                }
                d
            }
            Back => {
                let bar = sd_round_box(pt, [6.2, 12.0], [1.02, 4.9], 1.02);
                let tri = sd_polygon(pt, &[[10.55, 12.0], [17.3, 7.65], [17.3, 16.35]]) - 1.04;
                bar.min(tri)
            }
            Forward => {
                let mx = [24.0 - x, y];
                let bar = sd_round_box(mx, [6.2, 12.0], [1.02, 4.9], 1.02);
                let tri = sd_polygon(mx, &[[10.55, 12.0], [17.3, 7.65], [17.3, 16.35]]) - 1.04;
                bar.min(tri)
            }
            Toggle if p.playing => {
                let left = sd_round_box(pt, [8.65, 12.0], [1.62, 5.75], 1.32);
                let right = sd_round_box(pt, [15.35, 12.0], [1.62, 5.75], 1.32);
                left.min(right)
            }
            Toggle => sd_polygon(pt, &[[8.35, 6.8], [17.25, 12.0], [8.35, 17.2]]) - 1.32,
            Volume => {
                let cone = sd_polygon(
                    pt,
                    &[
                        [3.8, 9.6],
                        [6.95, 9.6],
                        [11.1, 5.85],
                        [11.1, 18.15],
                        [6.95, 14.4],
                        [3.8, 14.4],
                    ],
                ) - 0.80;
                let wave1 = sd_arc_deg(pt, [11.6, 12.0], 4.2, -36.0, 36.0) - hw;
                let wave2 = sd_arc_deg(pt, [11.6, 12.0], 7.4, -43.0, 43.0) - hw;
                cone.min(wave1).min(wave2)
            }
            Queue => {
                let rows = sd_segment(pt, [3.6, 6.3], [14.6, 6.3])
                    .min(sd_segment(pt, [3.6, 12.0], [11.5, 12.0]))
                    .min(sd_segment(pt, [3.6, 17.7], [10.8, 17.7]))
                    - hw;
                let head = sd_circle(pt, [16.2, 17.35], 2.25);
                let stem = sd_segment(pt, [17.95, 6.1], [17.95, 17.35]) - hw * 0.94;
                let flag =
                    sd_cubic(pt, [17.95, 6.1], [19.4, 6.3], [20.8, 7.3], [21.1, 9.2]) - hw * 0.94;
                rows.min(head).min(stem).min(flag)
            }
            Detach => {
                // Rounded desktop frame with top-right cutout for an elevated floating lyric card.
                let frame = (sd_round_box(pt, [11.5, 12.6], [7.8, 6.2], 2.4).abs() - hw)
                    .max(-sd_round_box(pt, [16.55, 7.55], [5.4, 4.2], 1.8));
                let card = sd_round_box(pt, [16.55, 7.55], [3.95, 2.75], 1.45);
                let arrow = sd_segment(pt, [6.8, 15.8], [10.8, 11.8])
                    .min(sd_polyline(pt, &[[7.8, 11.8], [10.8, 11.8], [10.8, 14.8]]))
                    - hw * 0.94;
                frame.min(card).min(arrow)
            }
            Show => {
                let tr = sd_polyline(pt, &[[14.2, 5.0], [19.0, 5.0], [19.0, 9.8]])
                    .min(sd_segment(pt, [18.8, 5.2], [13.9, 10.1]));
                let bl = sd_polyline(pt, &[[9.8, 19.0], [5.0, 19.0], [5.0, 14.2]])
                    .min(sd_segment(pt, [5.2, 18.8], [10.1, 13.9]));
                tr.min(bl) - hw
            }
            Lyrics => {
                let bubble_box = sd_round_box(pt, [12.0, 10.5], [8.3, 6.0], 2.75);
                let tail = sd_polygon(pt, &[[7.5, 15.0], [6.9, 19.2], [11.8, 15.0]]) - 0.5;
                let shell = bubble_box.min(tail).abs() - hw;
                let lines = (sd_segment(pt, [7.7, 9.0], [16.3, 9.0]).min(sd_segment(
                    pt,
                    [7.7, 12.4],
                    [13.2, 12.4],
                ))) - hw * 0.92;
                let base = shell.min(lines);
                if p.desktop && p.locked {
                    let cutout = sd_round_box(pt, [18.0, 16.5], [4.2, 4.4], 1.8);
                    let body = sd_round_box(pt, [18.0, 17.6], [2.75, 2.15], 0.9);
                    let shackle = (sd_arc_deg(pt, [18.0, 15.4], 1.55, 180.0, 360.0)
                        .min(sd_segment(pt, [16.45, 15.4], [16.45, 16.1]))
                        .min(sd_segment(pt, [19.55, 15.4], [19.55, 16.1])))
                        - hw * 0.78;
                    base.max(-cutout).min(body).min(shackle)
                } else {
                    base
                }
            }
            Cycle => match p.mode {
                Mode::Linear => {
                    let top = sd_segment(pt, [3.8, 8.0], [16.3, 8.0])
                        .min(sd_polyline(pt, &[[13.8, 5.5], [16.6, 8.0], [13.8, 10.5]]));
                    let bot = sd_segment(pt, [7.4, 16.0], [19.9, 16.0])
                        .min(sd_polyline(pt, &[[17.4, 13.5], [20.2, 16.0], [17.4, 18.5]]));
                    top.min(bot) - hw
                }
                Mode::Shuffle => {
                    let over = sd_cubic(pt, [3.8, 6.7], [10.6, 6.7], [11.8, 17.3], [18.8, 17.3])
                        .min(sd_polyline(pt, &[[16.2, 14.7], [19.1, 17.3], [16.2, 19.9]]))
                        - hw;
                    let under_curve =
                        sd_cubic(pt, [3.8, 17.3], [10.6, 17.3], [11.8, 6.7], [18.8, 6.7]) - hw;
                    let under_tip = sd_polyline(pt, &[[16.2, 4.1], [19.1, 6.7], [16.2, 9.3]]) - hw;
                    let under = under_curve.max(-(over - 1.35)).min(under_tip);
                    over.min(under)
                }
                Mode::All => repeat_loop_sdf(pt, hw),
                Mode::One => {
                    let loop_d = repeat_loop_sdf(pt, hw);
                    let one =
                        sd_polyline(pt, &[[10.45, 10.45], [12.3, 9.05], [12.3, 14.95]]) - hw * 0.86;
                    loop_d.min(one)
                }
            },
        }
    }

    pub fn paint(self, p: Playback, rgb: COLORREF, size: i32, mut put: impl FnMut(i32, i32, u32)) {
        if size <= 0 {
            return;
        }
        let scale = size as f32 / 24.0;
        let inv_scale = 24.0 / size as f32;
        // Optical stroke floor keeps small 16–20px taskbar glyphs crisp without bloating 32px icons.
        let hw = (0.92 * scale).max(0.70) * inv_scale;
        let aa = 0.68 * inv_scale;
        // 2×2 rotated-grid subpixel offsets in pixel space.
        const RGSS: [[f32; 2]; 4] = [
            [-0.125, -0.375],
            [0.375, -0.125],
            [-0.375, 0.125],
            [0.125, 0.375],
        ];
        let [r, g, b, _] = rgb.0.to_le_bytes();
        for j in 0..size {
            for i in 0..size {
                // Quick coarse reject at pixel center before 4× RGSS refinement.
                let cx = (i as f32 + 0.5) * inv_scale;
                let cy = (j as f32 + 0.5) * inv_scale;
                let coarse = self.sdf(p, [cx, cy], hw);
                if coarse > 1.25 * inv_scale {
                    continue;
                }
                let alpha = if coarse < -1.25 * inv_scale {
                    255u32
                } else {
                    let mut cov = 0.0_f32;
                    for [ox, oy] in RGSS {
                        let sx = (i as f32 + 0.5 + ox) * inv_scale;
                        let sy = (j as f32 + 0.5 + oy) * inv_scale;
                        let d = self.sdf(p, [sx, sy], hw);
                        cov += (0.5 - d / (2.0 * aa)).clamp(0.0, 1.0);
                    }
                    (cov * (255.0 / 4.0) + 0.5) as u32
                };
                if alpha > 0 {
                    let premul = |v: u8| ((v as u32 * alpha + 127) / 255) as u8;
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

fn repeat_loop_sdf(pt: [f32; 2], hw: f32) -> f32 {
    let top = sd_segment(pt, [4.2, 10.8], [4.2, 8.2])
        .min(sd_arc_deg(pt, [7.4, 8.2], 3.2, 180.0, 270.0))
        .min(sd_segment(pt, [7.4, 5.0], [18.7, 5.0]))
        .min(sd_polyline(pt, &[[15.9, 2.3], [18.9, 5.0], [15.9, 7.7]]));
    let bot = sd_segment(pt, [19.8, 13.2], [19.8, 15.8])
        .min(sd_arc_deg(pt, [16.6, 15.8], 3.2, 0.0, 90.0))
        .min(sd_segment(pt, [16.6, 19.0], [5.3, 19.0]))
        .min(sd_polyline(pt, &[[8.1, 16.3], [5.1, 19.0], [8.1, 21.7]]));
    top.min(bot) - hw
}

#[inline]
fn sd_circle(p: [f32; 2], c: [f32; 2], r: f32) -> f32 {
    (p[0] - c[0]).hypot(p[1] - c[1]) - r
}

#[inline]
fn sd_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (pax, pay) = (p[0] - a[0], p[1] - a[1]);
    let (bax, bay) = (b[0] - a[0], b[1] - a[1]);
    let denom = (bax * bax + bay * bay).max(1e-6);
    let h = ((pax * bax + pay * bay) / denom).clamp(0.0, 1.0);
    (pax - bax * h).hypot(pay - bay * h)
}

#[inline]
fn sd_polyline(p: [f32; 2], pts: &[[f32; 2]]) -> f32 {
    let mut d = f32::MAX;
    for pair in pts.windows(2) {
        d = d.min(sd_segment(p, pair[0], pair[1]));
    }
    d
}

#[inline]
fn sd_round_box(p: [f32; 2], c: [f32; 2], half: [f32; 2], r: f32) -> f32 {
    let qx = (p[0] - c[0]).abs() - (half[0] - r);
    let qy = (p[1] - c[1]).abs() - (half[1] - r);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
}

fn sd_polygon(p: [f32; 2], v: &[[f32; 2]]) -> f32 {
    let mut d = f32::MAX;
    let mut s = 1.0_f32;
    let n = v.len();
    for i in 0..n {
        let j = (i + n - 1) % n;
        let (vi, vj) = (v[i], v[j]);
        let (ex, ey) = (vj[0] - vi[0], vj[1] - vi[1]);
        let (wx, wy) = (p[0] - vi[0], p[1] - vi[1]);
        let denom = (ex * ex + ey * ey).max(1e-6);
        let t = ((wx * ex + wy * ey) / denom).clamp(0.0, 1.0);
        let (bx, by) = (wx - ex * t, wy - ey * t);
        d = d.min(bx * bx + by * by);
        let c1 = p[1] >= vi[1];
        let c2 = p[1] < vj[1];
        let c3 = ex * wy > ey * wx;
        if (c1 && c2 && c3) || (!c1 && !c2 && !c3) {
            s = -s;
        }
    }
    s * d.sqrt()
}

/// Unsigned distance to a circular arc in screen space (`0°` = +X, `90°` = +Y).
#[inline]
fn sd_arc_deg(p: [f32; 2], c: [f32; 2], r: f32, start_deg: f32, end_deg: f32) -> f32 {
    let mid = 0.5 * (start_deg + end_deg).to_radians();
    let half = 0.5 * (end_deg - start_deg).abs().to_radians();
    let (sm, cm) = mid.sin_cos();
    let (sh, ch) = half.sin_cos();
    let (qx, qy) = (p[0] - c[0], p[1] - c[1]);
    let rx = qx * cm + qy * sm;
    let ry = (-qx * sm + qy * cm).abs();
    if rx * sh >= ry * ch {
        (rx.hypot(ry) - r).abs()
    } else {
        (rx - r * ch).hypot(ry - r * sh)
    }
}

fn sd_cubic(p: [f32; 2], p0: [f32; 2], p1: [f32; 2], p2: [f32; 2], p3: [f32; 2]) -> f32 {
    const N: usize = 12;
    let mut prev = p0;
    let mut d = f32::MAX;
    for k in 1..=N {
        let t = k as f32 / N as f32;
        let u = 1.0 - t;
        let cur = [
            u * u * u * p0[0]
                + 3.0 * u * u * t * p1[0]
                + 3.0 * u * t * t * p2[0]
                + t * t * t * p3[0],
            u * u * u * p0[1]
                + 3.0 * u * u * t * p1[1]
                + 3.0 * u * t * t * p2[1]
                + t * t * t * p3[1],
        ];
        d = d.min(sd_segment(p, prev, cur));
        prev = cur;
    }
    d
}
