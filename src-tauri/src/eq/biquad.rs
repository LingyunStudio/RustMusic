//! 二阶 IIR 峰值/搁架均衡滤波器（Direct Form II Transposed）。

use super::BAND_FREQS;

#[derive(Clone, Copy, Default)]
pub(super) struct Biquad {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl Biquad {
    #[inline]
    pub(super) fn process(&mut self, c: &[f64; 5], x: f64) -> f64 {
        if !x.is_finite() {
            self.reset();
            return 0.0;
        }
        let y = c[0] * x + c[1] * self.x1 + c[2] * self.x2 - c[3] * self.y1 - c[4] * self.y2;
        if !y.is_finite() {
            self.reset();
            return 0.0;
        }
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }

    pub(super) fn reset(&mut self) {
        *self = Biquad::default();
    }
}

/// RBJ cookbook 双二阶滤波器系数：[b0, b1, b2, a1, a2]（已按 a0 归一化）
pub(super) fn design_band(i: usize, sr: f64, gain_db: f64) -> [f64; 5] {
    let f0 = BAND_FREQS[i].min(sr * 0.45).max(10.0);
    let w0 = 2.0 * std::f64::consts::PI * f0 / sr;
    let cosw = w0.cos();
    let sinw = w0.sin();
    let a = 10f64.powf(gain_db / 40.0);
    let sq = a.sqrt();

    let (b0, b1, b2, a0, a1, a2);
    if i == 0 {
        // lowshelf，S=1
        let alpha = sinw / 2.0 * std::f64::consts::SQRT_2;
        b0 = a * ((a + 1.0) - (a - 1.0) * cosw + 2.0 * sq * alpha);
        b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosw);
        b2 = a * ((a + 1.0) - (a - 1.0) * cosw - 2.0 * sq * alpha);
        a0 = (a + 1.0) + (a - 1.0) * cosw + 2.0 * sq * alpha;
        a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosw);
        a2 = (a + 1.0) + (a - 1.0) * cosw - 2.0 * sq * alpha;
    } else if i == 9 {
        // highshelf，S=1
        let alpha = sinw / 2.0 * std::f64::consts::SQRT_2;
        b0 = a * ((a + 1.0) + (a - 1.0) * cosw + 2.0 * sq * alpha);
        b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosw);
        b2 = a * ((a + 1.0) + (a - 1.0) * cosw - 2.0 * sq * alpha);
        a0 = (a + 1.0) - (a - 1.0) * cosw + 2.0 * sq * alpha;
        a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosw);
        a2 = (a + 1.0) - (a - 1.0) * cosw - 2.0 * sq * alpha;
    } else {
        // peaking，约一个倍频程带宽
        let q = 1.414;
        let alpha = sinw / (2.0 * q);
        b0 = 1.0 + alpha * a;
        b1 = -2.0 * cosw;
        b2 = 1.0 - alpha * a;
        a0 = 1.0 + alpha / a;
        a1 = -2.0 * cosw;
        a2 = 1.0 - alpha / a;
    }
    [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}
