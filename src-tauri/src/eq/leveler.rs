//! B 站流式实时响度均衡（ITU-R BS.1770-4 K 加权 + EBU R128 相对门限 + 舒适区曲线 + 解耦快速限幅）。
//! 只统计已解码帧，不预读、不阻塞起播。

/// 绝对静音门限：-49 LUFS（低于此能量的静音/底噪停顿不驱动增益追高）
const ABS_GATE_Z: f64 = 1.476e-5; // 10^((-49.0 + 0.691) / 10)
/// EBU R128 相对门限：当前节目平均响度以下 -10.0 LU（隔离字间停顿与换气，使有效段可做无偏积分）
const REL_GATE_LU: f64 = 10.0;
/// 提振目标响度（LUFS）：小音量视频向 -13.0 LUFS 提振
const BOOST_TARGET_LUFS: f64 = -13.0;
/// 0 dB 舒适直通区上限（LUFS）：[-13.0, -11.0] LUFS 正常音量视频保持 0 dB 原生饱满度
const UNITY_CEILING_LUFS: f64 = -11.0;
/// 商业音乐常见响度上沿（LUFS）：[-11.0, -8.0] 仅按 0.5:1 温和收敛，高于 -8.0 的爆音视频按 0.85:1 强力抑制
const LOUD_KNEE_LUFS: f64 = -8.0;
const MIN_GAIN: f64 = 0.422; // -7.5 dB（既能压住极端爆音，又绝不把大音量压得比正常视频还小）
const MAX_GAIN: f64 = 5.62; // +15.0 dB
const PEAK_CEILING: f64 = 0.96; // -0.35 dBFS 立体声联动真峰值上限

#[derive(Clone, Copy, Default)]
struct SideBiquad {
    z1: f64,
    z2: f64,
}

impl SideBiquad {
    #[inline]
    fn process(&mut self, c: &[f64; 5], x: f64) -> f64 {
        let y = c[0] * x + self.z1;
        self.z1 = c[1] * x - c[3] * y + self.z2;
        self.z2 = c[2] * x - c[4] * y;
        y
    }

    #[inline]
    fn flush_denormals(&mut self) {
        if self.z1.abs() < 1e-20 {
            self.z1 = 0.0;
        }
        if self.z2.abs() < 1e-20 {
            self.z2 = 0.0;
        }
    }

    #[inline]
    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }
}

/// 按当前采样率设计 ITU-R BS.1770-4 K 加权二级滤波器系数：[头部声学高频搁架, RLB 低频高通]
fn design_k_weighting(rate: f64) -> [[f64; 5]; 2] {
    let fs = rate.max(8_000.0);
    // Stage 1: High-shelf (+4.0 dB @ 1681.97 Hz, Q = 0.707175)
    let shelf = if 1681.974450955533 < 0.45 * fs {
        let a = 10.0_f64.powf(3.999843853973347 / 40.0);
        let w0 = std::f64::consts::TAU * 1681.974450955533 / fs;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * 0.7071752369554196);
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
    } else {
        [1.0, 0.0, 0.0, 0.0, 0.0]
    };

    // Stage 2: RLB High-pass (38.135 Hz, Q = 0.500327)
    let w0 = std::f64::consts::TAU * 38.13547087602444 / fs;
    let cos_w0 = w0.cos();
    let alpha = w0.sin() / (2.0 * 0.5003270373238773);
    let b0 = (1.0 + cos_w0) * 0.5;
    let b1 = -(1.0 + cos_w0);
    let b2 = (1.0 + cos_w0) * 0.5;
    let a0 = 1.0 + alpha;
    let a1 = -2.0 * cos_w0;
    let a2 = 1.0 - alpha;
    let hp = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];

    [shelf, hp]
}

/// 将测量到的节目响度（LUFS）映射为目标线性增益
#[inline]
fn gain_from_lufs(lufs: f64) -> f64 {
    let gain_db = if lufs < BOOST_TARGET_LUFS {
        let raw_boost = BOOST_TARGET_LUFS - lufs;
        // 极低电平区（-49..-38 LUFS，常见麦克风环境底噪）渐进收敛最大提振量，防止说话前把底噪炸满
        let floor_taper = ((lufs - (-49.0)) / 11.0).clamp(0.30, 1.0);
        raw_boost * floor_taper
    } else if lufs <= UNITY_CEILING_LUFS {
        // 正常音量舒适区（-13.0 .. -11.0 LUFS）：0 dB 原样直通，不压低正常视频
        0.0
    } else if lufs <= LOUD_KNEE_LUFS {
        // 常规流行 MV / 翻唱区（-11.0 .. -8.0 LUFS）：0.5:1 温和微调（最多 -1.5 dB），保留饱满动态
        -0.50 * (lufs - UNITY_CEILING_LUFS)
    } else {
        // 超高响度 / 爆音区（> -8.0 LUFS）：0.85:1 明显压制，防切歌炸耳
        -1.50 - 0.85 * (lufs - LOUD_KNEE_LUFS)
    };
    10.0_f64.powf(gain_db / 20.0).clamp(MIN_GAIN, MAX_GAIN)
}

pub(super) struct StreamLeveler {
    enabled: bool,
    block_frames: u32,
    frames: u32,
    z_accum: f64,
    k_coeffs: [[f64; 5]; 2],
    k_states: [[SideBiquad; 2]; 2],
    /// 4 × 100ms = 400ms BS.1770 瞬时响度滑窗
    ring: [f64; 4],
    ring_idx: usize,
    ring_len: usize,
    active_blocks: u32,
    quiet_blocks: u32,
    softer_blocks: u32,
    softer_lufs_sum: f64,
    program_lufs: f64,
    target: f64,
    /// 慢速节目响度增益（秒级平滑，绝不被单采样瞬态打断）
    program_gain: f64,
    /// 独立的立体声联动瞬态峰值限幅包络（0ms 起控，45ms 释放回 1.0）
    limiter_gain: f64,
    rise: f64,
    settle: f64,
    fall: f64,
    off_release: f64,
    lim_release: f64,
}

impl StreamLeveler {
    pub(super) fn new(rate: f64, enabled: bool) -> Self {
        let fs = rate.max(8_000.0);
        let coeff = |seconds: f64| 1.0 - (-1.0 / (fs * seconds)).exp();
        Self {
            enabled,
            block_frames: (fs / 10.0).round().max(1.0) as u32,
            frames: 0,
            z_accum: 0.0,
            k_coeffs: design_k_weighting(fs),
            k_states: [[SideBiquad::default(); 2]; 2],
            ring: [0.0; 4],
            ring_idx: 0,
            ring_len: 0,
            active_blocks: 0,
            quiet_blocks: 0,
            softer_blocks: 0,
            softer_lufs_sum: 0.0,
            program_lufs: BOOST_TARGET_LUFS,
            target: 1.0,
            program_gain: 1.0,
            limiter_gain: 1.0,
            rise: coeff(0.40),
            settle: coeff(1.20),
            fall: coeff(0.18),
            off_release: coeff(0.07),
            lim_release: coeff(0.045),
        }
    }

    pub(super) fn set_enabled(&mut self, enabled: bool) {
        if self.enabled != enabled {
            self.enabled = enabled;
            self.frames = 0;
            self.z_accum = 0.0;
            for ch in &mut self.k_states {
                for b in ch {
                    b.reset();
                }
            }
            self.ring = [0.0; 4];
            self.ring_idx = 0;
            self.ring_len = 0;
            self.active_blocks = 0;
            self.quiet_blocks = 0;
            self.softer_blocks = 0;
            self.softer_lufs_sum = 0.0;
            self.program_lufs = BOOST_TARGET_LUFS;
            self.target = 1.0;
        }
    }

    fn update_target(&mut self) {
        let sub_z = self.z_accum / self.frames as f64;
        self.frames = 0;
        self.z_accum = 0.0;

        if sub_z < ABS_GATE_Z {
            for ch in &mut self.k_states {
                for b in ch {
                    b.flush_denormals();
                }
            }
            // 停顿期间冻结目标增益；长静音（≥1.5s）后复位重新估计下一段，避免抬高空白底噪。
            self.quiet_blocks = self.quiet_blocks.saturating_add(1);
            if self.quiet_blocks >= 15 {
                self.target = 1.0;
                self.ring = [0.0; 4];
                self.ring_idx = 0;
                self.ring_len = 0;
                self.active_blocks = 0;
                self.program_lufs = BOOST_TARGET_LUFS;
                self.softer_blocks = 0;
                self.softer_lufs_sum = 0.0;
            }
            return;
        }

        self.quiet_blocks = 0;
        let sub_lufs = -0.691 + 10.0 * sub_z.max(1e-18).log10();
        self.ring[self.ring_idx] = sub_lufs;
        self.ring_idx = (self.ring_idx + 1) & 3;
        if self.ring_len < 4 {
            self.ring_len += 1;
        }
        let m_lufs = self.ring[..self.ring_len].iter().sum::<f64>() / self.ring_len as f64;

        if self.active_blocks == 0 {
            self.active_blocks = 1;
            self.program_lufs = sub_lufs;
        } else if sub_lufs < self.program_lufs - REL_GATE_LU {
            // 低于当前节目响度 -10 LU：短时停顿/换气不拉低均值（防止呼吸抽吸）；
            // 若热闹片头切到轻声解说（连续 1.2s 有声但低 >10 LU），切换至新段落基准。
            self.softer_blocks += 1;
            self.softer_lufs_sum += sub_lufs;
            if self.softer_blocks >= 12 {
                let new_lufs = self.softer_lufs_sum / self.softer_blocks as f64;
                self.program_lufs = new_lufs;
                self.ring = [new_lufs; 4];
                self.ring_idx = 0;
                self.ring_len = 4;
                self.active_blocks = 4;
                self.softer_blocks = 0;
                self.softer_lufs_sum = 0.0;
            }
        } else {
            self.softer_blocks = 0;
            self.softer_lufs_sum = 0.0;
            self.active_blocks = self.active_blocks.saturating_add(1);
            // 在对数响度（LUFS）域做无偏积分：单次 10ms 鼓点瞬态不会像线性平方能量那样成数十倍拉偏节目响度；
            // 前 6 块（0.6s）算术均值快速建初值，稳态仅当 400ms 持续响度整体跃升超过 +4.5 LU（安静前奏进副歌）时加快收敛。
            let weight = if self.active_blocks <= 6 {
                1.0 / self.active_blocks as f64
            } else if self.ring_len == 4 && m_lufs > self.program_lufs + 4.5 {
                0.20
            } else {
                0.05
            };
            self.program_lufs += weight * (sub_lufs - self.program_lufs);
        }

        if self.active_blocks >= 3 {
            let next_gain = gain_from_lufs(self.program_lufs);
            // 约 0.35 dB 死区防微小语调起伏频繁微调
            if (next_gain - self.target).abs() > 0.04 * self.target {
                self.target = next_gain;
            }
        }
    }

    #[inline]
    pub(super) fn process(&mut self, left: f32, right: f32) -> (f32, f32) {
        if !self.enabled && self.program_gain == 1.0 && self.limiter_gain == 1.0 {
            return (left, right);
        }
        let l = if left.is_finite() { left as f64 } else { 0.0 };
        let r = if right.is_finite() { right as f64 } else { 0.0 };

        if self.enabled {
            // 检测路径：左右声道各自经 K 加权滤波后累加功率，反相立体声不会相消
            let mut kl = self.k_states[0][0].process(&self.k_coeffs[0], l);
            kl = self.k_states[0][1].process(&self.k_coeffs[1], kl);
            let mut kr = self.k_states[1][0].process(&self.k_coeffs[0], r);
            kr = self.k_states[1][1].process(&self.k_coeffs[1], kr);
            self.z_accum += kl * kl + kr * kr;
            self.frames += 1;
            if self.frames >= self.block_frames {
                self.update_target();
            }
        }

        let coeff = if !self.enabled || (self.active_blocks == 0 && self.quiet_blocks >= 15) {
            self.off_release
        } else if self.target < self.program_gain {
            self.fall
        } else if self.quiet_blocks > 0 && self.active_blocks > 0 {
            0.0
        } else if self.active_blocks < 20 {
            self.rise
        } else {
            self.settle
        };
        self.program_gain += coeff * (self.target - self.program_gain);

        // 独立快速限幅包络以 45ms 时间常数回归 1.0，瞬态过后迅速恢复，不破坏慢速 program_gain
        self.limiter_gain += self.lim_release * (1.0 - self.limiter_gain);
        if (1.0 - self.limiter_gain).abs() < 1e-5 {
            self.limiter_gain = 1.0;
        }

        if !self.enabled && (self.program_gain - 1.0).abs() < 0.0001 && self.limiter_gain >= 0.9999
        {
            self.program_gain = 1.0;
            self.limiter_gain = 1.0;
            return (left, right);
        }

        let mut total_gain = self.program_gain * self.limiter_gain;
        let peak = l.abs().max(r.abs());
        if peak * total_gain > PEAK_CEILING && (self.enabled || total_gain > 1.0) {
            let cap = if self.enabled {
                PEAK_CEILING / peak
            } else {
                (PEAK_CEILING / peak).max(1.0)
            };
            self.limiter_gain = (cap / self.program_gain.max(1e-6)).min(1.0);
            total_gain = cap;
        }
        ((l * total_gain) as f32, (r * total_gain) as f32)
    }
}
