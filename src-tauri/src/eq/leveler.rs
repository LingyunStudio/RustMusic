//! B 站流式响度均衡。只统计已解码的帧，不预读、不缓存音频。

const TARGET_RMS: f64 = 0.126; // 约 -18 dBFS，按有效片段的双声道平均能量估计
const GATE_POWER: f64 = 0.004 * 0.004; // 约 -48 dBFS
const MIN_GAIN: f64 = 0.251; // -12 dB
const MAX_GAIN: f64 = 5.62; // +15 dB

pub(super) struct StreamLeveler {
    enabled: bool,
    block_frames: u32,
    frames: u32,
    power: f64,
    low: [f64; 2],
    low_coeff: f64,
    active_blocks: u32,
    quiet_blocks: u32,
    softer_blocks: u32,
    softer_power: f64,
    mean_power: f64,
    target: f64,
    gain: f64,
    rise: f64,
    settle: f64,
    fall: f64,
}

impl StreamLeveler {
    pub(super) fn new(rate: f64, enabled: bool) -> Self {
        let coeff = |seconds: f64| 1.0 - (-1.0 / (rate * seconds)).exp();
        Self {
            enabled,
            block_frames: (rate / 10.0).round().max(1.0) as u32,
            frames: 0,
            power: 0.0,
            low: [0.0; 2],
            low_coeff: 1.0 - (-std::f64::consts::TAU * 60.0 / rate).exp(),
            active_blocks: 0,
            quiet_blocks: 0,
            softer_blocks: 0,
            softer_power: 0.0,
            mean_power: 0.0,
            target: 1.0,
            gain: 1.0,
            rise: coeff(0.4),
            settle: coeff(1.8),
            fall: coeff(0.07),
        }
    }

    pub(super) fn set_enabled(&mut self, enabled: bool) {
        if self.enabled != enabled {
            self.enabled = enabled;
            self.frames = 0;
            self.low = [0.0; 2];
            self.power = 0.0;
            self.active_blocks = 0;
            self.quiet_blocks = 0;
            self.softer_blocks = 0;
            self.softer_power = 0.0;
            self.mean_power = 0.0;
            self.target = 1.0;
        }
    }

    fn update_target(&mut self) {
        let power = self.power / self.frames as f64;
        self.frames = 0;
        self.power = 0.0;
        if power < GATE_POWER {
            for low in &mut self.low {
                if low.abs() < 1e-20 {
                    *low = 0.0;
                }
            }
            // 停顿不追增益，长静音后重新估计下一段，避免抬高底噪。
            self.quiet_blocks = self.quiet_blocks.saturating_add(1);
            if self.quiet_blocks >= 15 {
                self.target = 1.0;
                self.active_blocks = 0;
                self.mean_power = 0.0;
                self.softer_blocks = 0;
                self.softer_power = 0.0;
            }
            return;
        }
        self.quiet_blocks = 0;
        self.active_blocks = self.active_blocks.saturating_add(1);
        // 前三块建立初值，之后向大音量快速收敛，向小音量缓慢跟随。
        let weight = if self.active_blocks <= 3 {
            1.0 / self.active_blocks as f64
        } else if power > self.mean_power {
            0.32
        } else {
            0.035
        };
        self.mean_power += weight * (power - self.mean_power);
        // 片头音乐切到轻声解说：持续低约 9 dB 达 1.2 秒后，用新片段重新估计。
        // 短暂的换气和停顿不会触发切换。
        if power < self.mean_power * 0.125 {
            self.softer_blocks += 1;
            self.softer_power += power;
            if self.softer_blocks == 12 {
                self.mean_power = self.softer_power / 12.0;
                self.active_blocks = 3;
                self.softer_blocks = 0;
                self.softer_power = 0.0;
            }
        } else {
            self.softer_blocks = 0;
            self.softer_power = 0.0;
        }
        if self.active_blocks >= 3 {
            let gain = (TARGET_RMS / self.mean_power.sqrt()).clamp(MIN_GAIN, MAX_GAIN);
            // 不为人声的轻微起伏反复调节。
            if (gain - self.target).abs() > 0.08 * self.target {
                self.target = gain;
            }
        }
    }

    #[inline]
    pub(super) fn process(&mut self, left: f32, right: f32) -> (f32, f32) {
        if !self.enabled && self.gain == 1.0 {
            return (left, right);
        }
        let l = if left.is_finite() { left as f64 } else { 0.0 };
        let r = if right.is_finite() { right as f64 } else { 0.0 };
        if self.enabled {
            // 仅在检测路径滤除直流和低频轰鸣，左右声道分别测量，反相不相消。
            let a = l - self.low[0];
            let b = r - self.low[1];
            self.low[0] += self.low_coeff * a;
            self.low[1] += self.low_coeff * b;
            self.power += (a * a + b * b) * 0.5;
            self.frames += 1;
            if self.frames >= self.block_frames {
                self.update_target();
            }
        }

        let coeff = if !self.enabled || self.target < self.gain {
            self.fall
        } else if self.quiet_blocks > 0 && self.active_blocks > 0 {
            0.0
        } else if self.active_blocks < 20 {
            self.rise
        } else {
            self.settle
        };
        self.gain += coeff * (self.target - self.gain);
        if !self.enabled && (self.gain - 1.0).abs() < 0.0001 {
            self.gain = 1.0;
            return (left, right);
        }
        // 在同一帧内同时保护两个声道。突发重音立即回退，随后缓慢恢复。
        let peak = l.abs().max(r.abs());
        if peak * self.gain > 0.96 && (self.enabled || self.gain > 1.0) {
            let cap = 0.96 / peak;
            self.gain = if self.enabled { cap } else { cap.max(1.0) };
        }
        ((l * self.gain) as f32, (r * self.gain) as f32)
    }
}
