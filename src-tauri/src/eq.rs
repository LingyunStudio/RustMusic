use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rodio::Source;

use crate::fx::FxShared;

pub const BAND_FREQS: [f64; 10] = [
    31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];

/// 透明软膝防削波限幅器：
/// |x| <= 0.95 区间 100% 线性无损直通，仅对超过 -0.44 dBFS 的峰值做平滑双曲正切软饱和，
/// 彻底杜绝均衡器正增益或响度增益导致声卡 PCM16/PCM24 量化硬削波破音。
#[inline]
fn soft_clip(x: f64) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    const KNEE: f64 = 0.95;
    const HEADROOM: f64 = 0.05;
    let ax = x.abs();
    if ax <= KNEE {
        x as f32
    } else {
        let compressed = KNEE + HEADROOM * ((ax - KNEE) / HEADROOM).tanh();
        compressed.copysign(x) as f32
    }
}

/// 均衡器与实时 DSP 参数（引擎与 UI 共享；音频线程全原子无锁读取）
pub struct EqShared {
    gains: [AtomicU32; 10],
    pub enabled: AtomicBool,
    /// EQ 前置增益（dB，-12.0..=+12.0）
    preamp_db: AtomicU32,
    /// 防削波软限幅开关（默认 true）
    pub anti_clip: AtomicBool,
    /// ReplayGain 响度归一化开关（默认 false）
    pub replay_gain_enabled: AtomicBool,
    /// 当前播放曲目的 ReplayGain 增益（dB，无标签时为 0.0）
    track_replay_gain_db: AtomicU32,
    /// 播放倍速（0.5..=2.0），供保持原调 WSOLA 时域变速读取
    speed: AtomicU32,
    /// 倍速保持原调开关（默认 true：走 WSOLA 变速不变调；false：走传统采样率变调）
    pub pitch_preserve: AtomicBool,
    pub version: AtomicU64,
}

impl EqShared {
    pub fn new(gains: [f32; 10], enabled: bool) -> Self {
        Self {
            gains: std::array::from_fn(|i| AtomicU32::new(gains[i].to_bits())),
            enabled: AtomicBool::new(enabled),
            preamp_db: AtomicU32::new(0.0f32.to_bits()),
            anti_clip: AtomicBool::new(true),
            replay_gain_enabled: AtomicBool::new(false),
            track_replay_gain_db: AtomicU32::new(0.0f32.to_bits()),
            speed: AtomicU32::new(1.0f32.to_bits()),
            pitch_preserve: AtomicBool::new(true),
            version: AtomicU64::new(1),
        }
    }

    pub fn set(&self, gains: [f32; 10], enabled: bool) {
        for (dst, &g) in self.gains.iter().zip(gains.iter()) {
            let clean = if g.is_finite() {
                g.clamp(-15.0, 15.0)
            } else {
                0.0
            };
            dst.store(clean.to_bits(), Ordering::Relaxed);
        }
        self.enabled.store(enabled, Ordering::Release);
        self.version.fetch_add(1, Ordering::Release);
    }

    pub fn set_preamp(&self, db: f32) {
        let clean = if db.is_finite() {
            db.clamp(-12.0, 12.0)
        } else {
            0.0
        };
        self.preamp_db.store(clean.to_bits(), Ordering::Relaxed);
        self.version.fetch_add(1, Ordering::Release);
    }

    #[inline]
    pub fn preamp(&self) -> f32 {
        f32::from_bits(self.preamp_db.load(Ordering::Relaxed))
    }

    pub fn set_anti_clip(&self, enabled: bool) {
        self.anti_clip.store(enabled, Ordering::Release);
        self.version.fetch_add(1, Ordering::Release);
    }

    #[inline]
    pub fn is_anti_clip(&self) -> bool {
        self.anti_clip.load(Ordering::Acquire)
    }

    pub fn set_replay_gain_enabled(&self, enabled: bool) {
        self.replay_gain_enabled.store(enabled, Ordering::Release);
        self.version.fetch_add(1, Ordering::Release);
    }

    #[inline]
    pub fn is_replay_gain_enabled(&self) -> bool {
        self.replay_gain_enabled.load(Ordering::Acquire)
    }

    pub fn set_track_replay_gain(&self, db: f32) {
        let clean = if db.is_finite() {
            db.clamp(-18.0, 12.0)
        } else {
            0.0
        };
        self.track_replay_gain_db
            .store(clean.to_bits(), Ordering::Relaxed);
        self.version.fetch_add(1, Ordering::Release);
    }

    #[inline]
    pub fn track_replay_gain(&self) -> f32 {
        f32::from_bits(self.track_replay_gain_db.load(Ordering::Relaxed))
    }

    pub fn set_speed(&self, speed: f32) {
        let clean = if speed.is_finite() {
            speed.clamp(0.5, 2.0)
        } else {
            1.0
        };
        self.speed.store(clean.to_bits(), Ordering::Relaxed);
    }

    #[inline]
    pub fn speed(&self) -> f32 {
        f32::from_bits(self.speed.load(Ordering::Relaxed))
    }

    pub fn set_pitch_preserve(&self, enabled: bool) {
        self.pitch_preserve.store(enabled, Ordering::Release);
    }

    #[inline]
    pub fn is_pitch_preserve(&self) -> bool {
        self.pitch_preserve.load(Ordering::Acquire)
    }

    #[inline]
    pub fn load_gains(&self) -> [f32; 10] {
        std::array::from_fn(|i| f32::from_bits(self.gains[i].load(Ordering::Relaxed)))
    }
}

#[derive(Clone, Copy, Default)]
struct Biquad {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl Biquad {
    #[inline]
    fn process(&mut self, c: &[f64; 5], x: f64) -> f64 {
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

    fn reset(&mut self) {
        *self = Biquad::default();
    }
}

/// RBJ cookbook 双二阶滤波器系数：[b0, b1, b2, a1, a2]（已按 a0 归一化）
fn design_band(i: usize, sr: f64, gain_db: f64) -> [f64; 5] {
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

/// 实时相位锁定双声道 WSOLA（Waveform Similarity Overlap-Add）变速不变调处理器。
/// - `speed ≈ 1.0` 时完全旁路，零缓冲延迟、零算力消耗；
/// - 激活时所有工作缓冲预分配复用，音频回调热路径零堆分配；
/// - 升余弦互补交叉淡入淡出（`fade[k] + (1 - fade[k]) == 1.0`），`speed=1.0` 时严格恒等重建。
struct WsolaStretcher {
    channels: usize,
    sr: u32,
    hop: usize,
    search: usize,
    fade: Vec<f32>,
    in_buf: Vec<f32>,
    in_start_frame: usize,
    tail: Vec<f32>,
    has_tail: bool,
    out_buf: Vec<f32>,
    out_idx: usize,
    /// 理想分析时钟与实际已消费帧之间的相位微调残差（确保局部对齐偏移永不累积成全局节奏漂移）
    drift: f64,
    /// 当前输出块中每输出一帧对应的真实源音频前进帧数（用于精确推进 pos_ms）
    out_src_step: f64,
    input_eof: bool,
}

impl WsolaStretcher {
    fn new(sr: u32, channels: usize) -> Self {
        let ch = channels.clamp(1, 2);
        let rate = sr.max(8_000);
        // 16ms 合成帧移（48kHz 下 768 帧），5ms 相位对齐搜索半径（覆盖 >100Hz 基频整周期且严格小于 0.5*hop）
        let hop = ((rate as usize * 16) / 1000).max(128);
        let search = ((rate as usize * 5) / 1000).max(40);
        let fade: Vec<f32> = (0..hop)
            .map(|k| {
                let phase = std::f32::consts::PI * (k as f32) / (hop as f32);
                0.5 - 0.5 * phase.cos()
            })
            .collect();
        Self {
            channels: ch,
            sr: rate,
            hop,
            search,
            fade,
            in_buf: Vec::with_capacity((hop * 6) * ch),
            in_start_frame: 0,
            tail: vec![0.0; hop * ch],
            has_tail: false,
            out_buf: Vec::with_capacity(hop * ch),
            out_idx: 0,
            drift: 0.0,
            out_src_step: 1.0,
            input_eof: false,
        }
    }

    fn reconfigure_if_needed(&mut self, sr: u32, channels: usize) {
        let ch = channels.clamp(1, 2);
        let rate = sr.max(8_000);
        if self.sr != rate || self.channels != ch {
            *self = Self::new(rate, ch);
        }
    }

    fn reset(&mut self) {
        self.in_buf.clear();
        self.in_start_frame = 0;
        self.has_tail = false;
        self.out_buf.clear();
        self.out_idx = 0;
        self.drift = 0.0;
        self.out_src_step = 1.0;
        self.input_eof = false;
    }

    #[inline]
    fn buffered_frames(&self) -> usize {
        (self.in_buf.len() / self.channels).saturating_sub(self.in_start_frame)
    }

    fn compact_in_buf(&mut self) {
        if self.in_start_frame >= self.hop * 3 {
            let drop_samples = self.in_start_frame * self.channels;
            self.in_buf.copy_within(drop_samples.., 0);
            self.in_buf.truncate(self.in_buf.len() - drop_samples);
            self.in_start_frame = 0;
        }
    }

    /// 拉取输入直至满足 `min_frames` 或到达源末尾
    fn fill_input<F>(&mut self, min_frames: usize, mut pull_frame: F)
    where
        F: FnMut(&mut [f32]) -> bool,
    {
        if self.input_eof {
            return;
        }
        self.compact_in_buf();
        let ch = self.channels;
        let mut tmp = [0.0f32; 2];
        while self.buffered_frames() < min_frames {
            if pull_frame(&mut tmp[..ch]) {
                self.in_buf.extend_from_slice(&tmp[..ch]);
            } else {
                self.input_eof = true;
                break;
            }
        }
    }

    /// 生成下一个合成块（`hop` 帧）
    fn synthesize_block<F>(&mut self, speed: f32, mut pull_frame: F) -> bool
    where
        F: FnMut(&mut [f32]) -> bool,
    {
        let ch = self.channels;
        let hop = self.hop;
        self.out_buf.clear();
        self.out_idx = 0;

        if !self.has_tail {
            self.fill_input(hop * 2, &mut pull_frame);
            let avail = self.buffered_frames();
            if avail == 0 {
                return false;
            }
            if avail < hop * 2 {
                let start_s = self.in_start_frame * ch;
                let end_s = start_s + avail * ch;
                self.out_buf.extend_from_slice(&self.in_buf[start_s..end_s]);
                self.in_start_frame += avail;
                self.out_src_step = 1.0;
                return !self.out_buf.is_empty();
            }
            let s0 = self.in_start_frame * ch;
            self.out_buf
                .extend_from_slice(&self.in_buf[s0..s0 + hop * ch]);
            self.tail
                .copy_from_slice(&self.in_buf[s0 + hop * ch..s0 + 2 * hop * ch]);
            self.has_tail = true;
            // 首块直出 [0..hop)，tail 保留自然延续 [hop..2*hop)；
            // 下一块从 in_start_frame 起跳 Ha = hop * speed 即可与 tail 对齐
            self.out_src_step = 1.0;
            return true;
        }

        let ideal_need = (self.drift + (hop as f64) * (speed as f64)).max(1.0);
        let ha = (ideal_need.round() as usize).max(1);
        let need = ha + self.search + hop * 2;
        self.fill_input(need, &mut pull_frame);
        let avail = self.buffered_frames();

        if avail <= hop * 2 || (self.input_eof && avail < ha + hop) {
            // 曲末收尾：前一块已输出 [0..hop)，此处把尚未输出的余量按当前倍速平滑抽样排空并终止
            if avail > hop {
                let rem = avail - hop;
                let out_rem = ((rem as f32 / speed.max(0.5)).round() as usize).max(1);
                let base_f = self.in_start_frame + hop;
                for i in 0..out_rem {
                    let src_f = base_f + ((i * rem) / out_rem).min(rem - 1);
                    let si = src_f * ch;
                    self.out_buf.push(self.in_buf[si]);
                    if ch == 2 {
                        self.out_buf.push(self.in_buf[si + 1]);
                    }
                }
                self.in_start_frame += avail;
                self.out_src_step = (avail as f64) / (out_rem as f64);
                return !self.out_buf.is_empty();
            }
            self.in_start_frame += avail;
            return false;
        }

        let max_start = avail - hop * 2;
        let nominal = ha.min(max_start).max(1);
        let min_cand = nominal.saturating_sub(self.search).max(1);
        let max_cand = (nominal + self.search).min(max_start).max(min_cand);

        // 波形相似度搜索（最小化平均绝对差 SAD；步长 2 兼顾对齐精度与极低 CPU 开销）
        let mut best_cand = nominal;
        if max_cand > min_cand {
            let mut best_sad = f32::MAX;
            let base_frame = self.in_start_frame;
            // 搜索步长 2，在最优附近再做 ±1 精细收敛
            let mut c = min_cand;
            while c <= max_cand {
                let mut sad = 0.0f32;
                let cand_base = (base_frame + c) * ch;
                let mut k = 0;
                while k < hop {
                    let ti = k * ch;
                    let ci = cand_base + ti;
                    let mut diff = (self.tail[ti] - self.in_buf[ci]).abs();
                    if ch == 2 {
                        diff += (self.tail[ti + 1] - self.in_buf[ci + 1]).abs();
                    }
                    sad += diff;
                    k += 4;
                }
                if sad < best_sad {
                    best_sad = sad;
                    best_cand = c;
                }
                c += 2;
            }
            // ±1 样本精细微调
            for fine in [best_cand.saturating_sub(1), (best_cand + 1).min(max_cand)] {
                let mut sad = 0.0f32;
                let cand_base = (base_frame + fine) * ch;
                let mut k = 0;
                while k < hop {
                    let ti = k * ch;
                    let ci = cand_base + ti;
                    let mut diff = (self.tail[ti] - self.in_buf[ci]).abs();
                    if ch == 2 {
                        diff += (self.tail[ti + 1] - self.in_buf[ci + 1]).abs();
                    }
                    sad += diff;
                    k += 4;
                }
                if sad < best_sad {
                    best_sad = sad;
                    best_cand = fine;
                }
            }
        }

        // 升余弦互补交叉淡化合成 [0..hop)，并将 [hop..2*hop) 存为下一跳的自然延续 tail
        let chosen_base = (self.in_start_frame + best_cand) * ch;
        for k in 0..hop {
            let w = self.fade[k];
            let nw = 1.0 - w;
            let ti = k * ch;
            let ci = chosen_base + ti;
            self.out_buf.push(self.tail[ti] * nw + self.in_buf[ci] * w);
            if ch == 2 {
                self.out_buf
                    .push(self.tail[ti + 1] * nw + self.in_buf[ci + 1] * w);
            }
        }
        let next_tail_start = chosen_base + hop * ch;
        self.tail
            .copy_from_slice(&self.in_buf[next_tail_start..next_tail_start + hop * ch]);
        self.in_start_frame += best_cand;
        self.drift = (ideal_need - best_cand as f64).clamp(-(hop as f64), hop as f64);
        self.out_src_step = best_cand as f64 / hop as f64;
        true
    }

    /// 取一个输出样本，同时在帧边界返回真实推进的源帧数增量
    #[inline]
    fn next_sample<F>(&mut self, speed: f32, pull_frame: F) -> Option<(f32, f64)>
    where
        F: FnMut(&mut [f32]) -> bool,
    {
        if self.out_idx >= self.out_buf.len() && !self.synthesize_block(speed, pull_frame) {
            return None;
        }
        let s = self.out_buf[self.out_idx];
        self.out_idx += 1;
        let frame_done = self.out_idx % self.channels == 0;
        let delta = if frame_done { self.out_src_step } else { 0.0 };
        Some((s, delta))
    }
}

/// 包裹 rodio 音源的 10 段均衡器 + 前置增益/ReplayGain/软限幅 + WSOLA 变速不变调，
/// 同时负责播放位置统计（供进度条/SMTC 使用）与皮肤律动采样分接（FxShared，见 fx.rs）
pub struct EqSource<S> {
    inner: S,
    /// 底层解码器的真实声道数（5.1 全景声为 6，7.1 为 8）
    in_channels: usize,
    /// 对外输出的声道数（>2 的多声道环绕声在 EqSource 内按 ITU-R BS.775 下混为立体声 2 声道）
    channels: usize,
    cur: usize,
    pending_r: Option<f32>,
    sr: f64,
    shared: Arc<EqShared>,
    ver: u64,
    /// 栈上定长系数与状态数组：音频线程切换 EQ 参数时零锁、零堆分配
    coeffs: [[f64; 5]; 10],
    states: [[Biquad; 10]; 2],
    /// 预计算的线性前置总增益（EQ Preamp + ReplayGain）
    linear_gain: f64,
    anti_clip: bool,
    wsola: WsolaStretcher,
    wsola_was_active: bool,
    /// 累计推进的源音频帧数（浮点累加兼容 WSOLA 非整数倍帧推进）
    src_frames: f64,
    out_frames: u64,
    base_ms: f64,
    pos_ms: Arc<AtomicU64>,
    fx: Option<Arc<FxShared>>,
    /// 当前帧（跨声道）样本和，帧满时取均值推入 fx
    frame_sum: f32,
}

impl<S: Source> EqSource<S> {
    pub fn new(inner: S, shared: Arc<EqShared>, pos_ms: Arc<AtomicU64>) -> Self {
        Self::with_base(inner, shared, pos_ms, 0.0)
    }

    /// base_ms：流起始的时间偏移（seek 定位后的起点毫秒）
    pub fn with_base(
        inner: S,
        shared: Arc<EqShared>,
        pos_ms: Arc<AtomicU64>,
        base_ms: f64,
    ) -> Self {
        let in_channels = (u16::from(inner.channels()) as usize).max(1);
        let channels = if in_channels > 2 { 2 } else { in_channels };
        let sr_u32 = u32::from(inner.sample_rate()).max(8_000);
        let sr = f64::from(sr_u32);
        let mut s = Self {
            inner,
            in_channels,
            channels,
            cur: 0,
            pending_r: None,
            sr,
            shared,
            ver: u64::MAX,
            coeffs: [[1.0, 0.0, 0.0, 0.0, 0.0]; 10],
            states: [[Biquad::default(); 10]; 2],
            linear_gain: 1.0,
            anti_clip: true,
            wsola: WsolaStretcher::new(sr_u32, channels),
            wsola_was_active: false,
            src_frames: 0.0,
            out_frames: 0,
            base_ms,
            pos_ms,
            fx: None,
            frame_sum: 0.0,
        };
        s.refresh();
        s
    }

    /// 挂接皮肤律动采样分接（分析的是 EQ 后的实际输出）
    pub fn with_fx(mut self, fx: Arc<FxShared>) -> Self {
        fx.set_rate(self.sr);
        self.fx = Some(fx);
        self
    }

    fn refresh(&mut self) {
        let cur_sr_u32 = u32::from(self.inner.sample_rate());
        let cur_sr = f64::from(cur_sr_u32);
        let sr_changed = cur_sr > 0.0 && (cur_sr - self.sr).abs() > 1.0;
        if sr_changed {
            self.sr = cur_sr;
            self.wsola
                .reconfigure_if_needed(cur_sr_u32.max(8_000), self.channels);
            if let Some(fx) = &self.fx {
                fx.set_rate(cur_sr);
            }
        }
        let v = self.shared.version.load(Ordering::Acquire);
        if v != self.ver || sr_changed {
            let gains = self.shared.load_gains();
            for i in 0..10 {
                self.coeffs[i] = design_band(i, self.sr, gains[i] as f64);
            }
            let eq_on = self.shared.enabled.load(Ordering::Acquire);
            let preamp_db = if eq_on {
                self.shared.preamp() as f64
            } else {
                0.0
            };
            let rg_db = if self.shared.is_replay_gain_enabled() {
                self.shared.track_replay_gain() as f64
            } else {
                0.0
            };
            let total_db = preamp_db + rg_db;
            self.linear_gain = if total_db.abs() < 1e-4 {
                1.0
            } else {
                10f64.powf(total_db / 20.0)
            };
            self.anti_clip = self.shared.is_anti_clip();
            // 只换系数、保留滤波器状态：播放中拖动滑块时避免咔哒声
            self.ver = v;
        }
    }

    /// 从底层解码器拉取单个下混后的样本（立体声或单声道）
    #[inline]
    fn pull_downmixed_sample(
        inner: &mut S,
        in_channels: usize,
        pending_r: &mut Option<f32>,
    ) -> Option<f32> {
        if in_channels <= 2 {
            inner.next()
        } else if let Some(r) = pending_r.take() {
            Some(r)
        } else {
            // 多声道环绕声（如 QQ 臻品全景声 5.1 / 酷狗蝰蛇全景声 5.1）：
            // 按 ITU-R BS.775 矩阵把一帧多声道下混为 L/R，完整保留中置人声(FC)、低音(LFE)与环绕(SL/SR)
            let mut raw = [0.0f32; 16];
            let n = in_channels.min(16);
            for i in 0..in_channels {
                let s = inner.next()?;
                if i < n {
                    raw[i] = s;
                }
            }
            let (l, r) = match in_channels {
                6 => {
                    // 5.1 FLAC 声道序：FL, FR, FC, LFE, BL/SL, BR/SR
                    let inv_sqrt2 = std::f32::consts::FRAC_1_SQRT_2;
                    let c = inv_sqrt2 * raw[2] + 0.5 * raw[3];
                    (
                        (raw[0] + c + inv_sqrt2 * raw[4]) * 0.58578644,
                        (raw[1] + c + inv_sqrt2 * raw[5]) * 0.58578644,
                    )
                }
                8 => {
                    // 7.1 声道序：FL, FR, FC, LFE, BL, BR, SL, SR
                    let inv_sqrt2 = std::f32::consts::FRAC_1_SQRT_2;
                    let c = inv_sqrt2 * raw[2] + 0.5 * raw[3];
                    (
                        (raw[0] + c + 0.5 * (raw[4] + raw[6])) * 0.55,
                        (raw[1] + c + 0.5 * (raw[5] + raw[7])) * 0.55,
                    )
                }
                _ => {
                    let mut l_sum = 0.0f32;
                    let mut r_sum = 0.0f32;
                    for i in 0..n {
                        if i % 2 == 0 {
                            l_sum += raw[i];
                        } else {
                            r_sum += raw[i];
                        }
                    }
                    let scale = 2.0 / (n as f32);
                    (l_sum * scale, r_sum * scale)
                }
            };
            *pending_r = Some(r);
            Some(l)
        }
    }
}

impl<S: Source> Iterator for EqSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let speed = self.shared.speed();
        let use_wsola = self.shared.is_pitch_preserve() && (speed - 1.0).abs() >= 0.005;
        if !use_wsola && self.wsola_was_active {
            // 从 WSOLA 切回 1.0x 直通：先排空已读入 WSOLA 预读区的少量样本，避免吃字跳音
            if self.wsola.out_idx < self.wsola.out_buf.len() {
                let s = self.wsola.out_buf[self.wsola.out_idx];
                self.wsola.out_idx += 1;
                let frame_done = self.wsola.out_idx % self.channels == 0;
                return self.finish_sample(s, if frame_done { self.wsola.out_src_step } else { 0.0 });
            }
            let start_s = self.wsola.in_start_frame * self.channels;
            if start_s < self.wsola.in_buf.len() {
                let s = self.wsola.in_buf[start_s];
                // 逐样本排空时临时借用 out_buf 接管剩余尾缓冲并一次性 reset
                let rest = self.wsola.in_buf[start_s + 1..].to_vec();
                self.wsola.reset();
                self.wsola.out_buf = rest;
                self.wsola.out_idx = 0;
                self.wsola.out_src_step = 1.0;
                let frame_done = self.channels == 1;
                return self.finish_sample(s, if frame_done { 1.0 } else { 0.0 });
            }
            self.wsola.reset();
            self.wsola_was_active = false;
        }

        let (x, src_delta) = if use_wsola {
            self.wsola_was_active = true;
            let inner = &mut self.inner;
            let in_ch = self.in_channels;
            let pending_r = &mut self.pending_r;
            self.wsola.next_sample(speed, |dst| {
                for slot in dst.iter_mut() {
                    match Self::pull_downmixed_sample(inner, in_ch, pending_r) {
                        Some(v) => *slot = v,
                        None => return false,
                    }
                }
                true
            })?
        } else {
            let v = Self::pull_downmixed_sample(
                &mut self.inner,
                self.in_channels,
                &mut self.pending_r,
            )?;
            let frame_done = self.cur + 1 >= self.channels;
            (v, if frame_done { 1.0 } else { 0.0 })
        };

        self.finish_sample(x, src_delta)
    }
}

impl<S: Source> EqSource<S> {
    #[inline]
    fn finish_sample(&mut self, x: f32, src_delta: f64) -> Option<f32> {
        self.refresh();
        let eq_on = self.shared.enabled.load(Ordering::Acquire);
        let gain_active = (self.linear_gain - 1.0).abs() >= 1e-4;
        let out = if eq_on || gain_active {
            let mut s = (x as f64) * self.linear_gain;
            if eq_on {
                let ch = self.cur.min(1);
                let coeffs = &self.coeffs;
                for (b, c) in self.states[ch].iter_mut().zip(coeffs.iter()) {
                    s = b.process(c, s);
                }
            }
            if self.anti_clip {
                soft_clip(s)
            } else {
                s as f32
            }
        } else {
            x
        };
        self.frame_sum += out;
        self.cur += 1;
        if self.cur >= self.channels {
            self.cur = 0;
            // 帧满：声道平均 → 单声道样本推给律动分析（音频线程安全：无锁无分配）
            if let Some(fx) = &self.fx {
                fx.push(self.frame_sum / self.channels as f32);
            }
            self.frame_sum = 0.0;
            self.src_frames += src_delta;
            self.out_frames += 1;
            // 每 256 帧更新一次 pos_ms（约 5ms 粒度），避免音频线程每秒 44k~192k 次原子写
            if (self.out_frames & 255) == 0 || self.out_frames == 1 {
                let pos = self.base_ms + self.src_frames * 1000.0 / self.sr;
                self.pos_ms.store(pos.max(0.0) as u64, Ordering::Relaxed);
            }
        }
        Some(out)
    }
}

impl<S: Source> Source for EqSource<S> {
    fn current_span_len(&self) -> Option<usize> {
        let ch = self.channels.max(1);
        let fallback = 512 * ch;
        let use_wsola =
            self.shared.is_pitch_preserve() && (self.shared.speed() - 1.0).abs() >= 0.005;
        if self.in_channels != self.channels || use_wsola || self.wsola_was_active {
            Some(fallback)
        } else {
            self.inner
                .current_span_len()
                .filter(|&len| len > 0 && len % ch == 0)
                .or(Some(fallback))
        }
    }

    fn channels(&self) -> rodio::ChannelCount {
        rodio::ChannelCount::new(self.channels as u16)
            .unwrap_or(rodio::ChannelCount::new(2).unwrap())
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        rodio::SampleRate::new(self.sr as u32).unwrap_or(rodio::SampleRate::new(48000).unwrap())
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.inner.try_seek(pos)?;
        self.base_ms = pos.as_secs_f64() * 1000.0;
        self.src_frames = 0.0;
        self.out_frames = 0;
        self.cur = 0;
        self.pending_r = None;
        self.frame_sum = 0.0;
        self.wsola.reset();
        self.wsola_was_active = false;
        for ch in &mut self.states {
            for b in ch {
                b.reset();
            }
        }
        self.pos_ms.store(self.base_ms as u64, Ordering::Relaxed);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use rodio::mixer;
    use rodio::Player;
    use rodio::{ChannelCount, SampleRate};
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use std::thread;

    #[test]
    fn test_eq_source_atmos_to_hires_resampling() {
        let (mixer, mut mixer_rx) = mixer::mixer(
            ChannelCount::new(2).unwrap(),
            SampleRate::new(48000).unwrap(),
        );
        let player = Arc::new(Player::connect_new(&mixer));

        let running = Arc::new(AtomicBool::new(true));
        let count_96 = Arc::new(AtomicUsize::new(0));

        let running_clone = running.clone();
        let count_clone = count_96.clone();
        let audio_thread = thread::spawn(move || {
            while running_clone.load(Ordering::Relaxed) {
                if let Some(s) = mixer_rx.next() {
                    if s > 0.15 {
                        count_clone.fetch_add(1, Ordering::Relaxed);
                    }
                } else {
                    break;
                }
            }
        });

        // 1. Play 6-channel 44.1kHz track (Viper Atmos downmixed)
        let ch6 = ChannelCount::new(6).unwrap();
        let sr44 = SampleRate::new(44100).unwrap();
        let data6 = vec![0.01f32; 6 * 2000];
        let src6 = SamplesBuffer::new(ch6, sr44, data6);
        let shared = Arc::new(EqShared::new([0.0; 10], false));
        let pos = Arc::new(AtomicU64::new(0));
        let eq6 = EqSource::new(src6, shared.clone(), pos.clone());

        player.append(eq6);
        player.play();

        thread::sleep(Duration::from_millis(50));

        // 2. Now user switches to 2-channel 96kHz (Viper Clear / Master)
        player.clear();

        let ch2 = ChannelCount::new(2).unwrap();
        let sr96 = SampleRate::new(96000).unwrap();
        let data2 = vec![0.2f32; 2 * 96000];
        let src2 = SamplesBuffer::new(ch2, sr96, data2);
        let eq2 = EqSource::new(src2, shared.clone(), pos.clone());

        player.append(eq2);
        player.play();

        while !player.empty() {
            thread::sleep(Duration::from_millis(10));
        }
        thread::sleep(Duration::from_millis(50));
        running.store(false, Ordering::Relaxed);
        let _ = audio_thread.join();

        let count = count_96.load(Ordering::Relaxed);
        assert!(
            (count as i64 - 96000).abs() < 500,
            "Expected ~96000 samples, but got {count}! Resampler was STUCK in 44.1kHz!",
        );
    }

    #[test]
    fn test_eq_preamp_and_soft_anti_clip() {
        let ch = ChannelCount::new(1).unwrap();
        let sr = SampleRate::new(48000).unwrap();
        // 0.9 幅度 1kHz 正弦波 + 1kHz 频段 +12dB 极端提升：防削波开启时绝不越过 [-1.0, 1.0]
        let input: Vec<f32> = (0..4800)
            .map(|i| 0.9 * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / 48000.0).sin())
            .collect();
        let mut gains = [0.0f32; 10];
        gains[5] = 12.0;
        let shared = Arc::new(EqShared::new(gains, true));
        shared.set_anti_clip(true);
        let pos = Arc::new(AtomicU64::new(0));
        let eq = EqSource::new(SamplesBuffer::new(ch, sr, input), shared, pos);
        let out: Vec<f32> = eq.collect();
        assert_eq!(out.len(), 4800);
        assert!(
            out.iter().all(|&s| s.is_finite() && (-1.0..=1.0).contains(&s)),
            "Soft clipper failed to bound boosted EQ output within [-1.0, 1.0]"
        );
    }

    #[test]
    fn test_wsola_pitch_preserving_time_stretch() {
        let ch = ChannelCount::new(1).unwrap();
        let sr = 48_000u32;
        // 1 秒 440Hz 标准音 A4
        let input: Vec<f32> = (0..sr as usize)
            .map(|i| 0.6 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin())
            .collect();
        let shared = Arc::new(EqShared::new([0.0; 10], false));
        shared.set_pitch_preserve(true);
        shared.set_speed(1.5);
        let pos = Arc::new(AtomicU64::new(0));
        let eq = EqSource::new(
            SamplesBuffer::new(ch, SampleRate::new(sr).unwrap(), input),
            shared,
            pos.clone(),
        );
        let out: Vec<f32> = eq.collect();
        // 1.5x 倍速：输出时长应约为 1.0 / 1.5 = 0.667 秒（约 32000 样本）
        let expected_len = (sr as f32 / 1.5) as isize;
        assert!(
            (out.len() as isize - expected_len).abs() < 3500,
            "Expected ~{expected_len} stretched samples, got {}",
            out.len()
        );
        // 验证音高（过零频率）仍保持在 440Hz ± 15Hz，而非传统重采样变调后的 660Hz！
        let slice = &out[2000..out.len() - 2000];
        let mut pos_crossings = 0usize;
        for w in slice.windows(2) {
            if w[0] <= 0.0 && w[1] > 0.0 {
                pos_crossings += 1;
            }
        }
        let est_hz = pos_crossings as f32 * sr as f32 / slice.len() as f32;
        assert!(
            (est_hz - 440.0).abs() < 15.0,
            "Pitch shifted! Expected ~440Hz, got {est_hz}Hz"
        );
    }
}
