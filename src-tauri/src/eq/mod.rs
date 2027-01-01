//! 10 段参量均衡器、前置防削波/ReplayGain 增益、WSOLA 变速不变调与频谱分接。

mod biquad;
mod leveler;
mod wsola;

use biquad::{design_band, Biquad};
use leveler::StreamLeveler;
use wsola::WsolaStretcher;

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
    /// 响度均衡开关（B 站实时分析，其他来源使用 ReplayGain，默认 false）
    pub replay_gain_enabled: AtomicBool,
    /// 当前播放曲目的 ReplayGain 增益（dB，无标签时为 0.0）
    track_replay_gain_db: AtomicU32,
    /// 播放倍速（0.5..=2.0），供保持原调 WSOLA 时域变速读取
    speed: AtomicU32,
    /// 倍速保持原调开关（默认 true：走 WSOLA 变速不变调；false：走传统采样率变调）
    pub pitch_preserve: AtomicBool,
    pub version: AtomicU64,
    pub(crate) monitor: std::sync::OnceLock<std::thread::Thread>,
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
            monitor: std::sync::OnceLock::new(),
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
    leveler: Option<Box<StreamLeveler>>,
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
    #[cfg(test)]
    pub fn new(inner: S, shared: Arc<EqShared>, pos_ms: Arc<AtomicU64>) -> Self {
        Self::with_base(inner, shared, pos_ms, 0.0, false)
    }

    /// base_ms：流起始的时间偏移（seek 定位后的起点毫秒）
    pub fn with_base(
        inner: S,
        shared: Arc<EqShared>,
        pos_ms: Arc<AtomicU64>,
        base_ms: f64,
        live_leveling: bool,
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
            leveler: live_leveling
                .then(|| Box::new(StreamLeveler::new(sr, shared.is_replay_gain_enabled()))),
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
            let normalize = self.shared.is_replay_gain_enabled();
            if let Some(live) = self.leveler.as_deref_mut() {
                if sr_changed {
                    *live = StreamLeveler::new(self.sr, normalize);
                } else {
                    live.set_enabled(normalize);
                }
            }
            let rg_db = if normalize && self.leveler.is_none() {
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
        leveler: Option<&mut StreamLeveler>,
    ) -> Option<f32> {
        if in_channels <= 2 && leveler.is_none() {
            return inner.next();
        }
        if let Some(r) = pending_r.take() {
            return Some(r);
        }
        let (l, r) = if in_channels <= 2 {
            let l = inner.next()?;
            (l, if in_channels == 1 { l } else { inner.next()? })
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
            match in_channels {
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
            }
        };
        // 按源帧测量，避免倍速拉伸时重复统计或跳过片段。
        let (l, r) = match leveler {
            Some(live) => live.process(l, r),
            None => (l, r),
        };
        if in_channels != 1 {
            *pending_r = Some(r);
        }
        Some(l)
    }
}

// Rodio releases a completed source after updating its queue length. Wake
// the monitor without doing I/O or acquiring the player's locks in the mixer.
impl<S> Drop for EqSource<S> {
    fn drop(&mut self) {
        if let Some(monitor) = self.shared.monitor.get() {
            monitor.unpark();
        }
    }
}

impl<S: Source> Iterator for EqSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.cur == 0 {
            self.refresh();
        }
        let speed = self.shared.speed();
        // 在帧边界切换，避免半帧错位导致进度增量被丢弃。
        let use_wsola = if self.cur == 0 {
            self.shared.is_pitch_preserve() && (speed - 1.0).abs() >= 0.005
        } else {
            self.wsola_was_active
        };
        if !use_wsola && self.wsola_was_active {
            if self.wsola.out_idx == self.wsola.out_buf.len() {
                self.wsola.drain_unplayed();
            }
            if let Some(&s) = self.wsola.out_buf.get(self.wsola.out_idx) {
                self.wsola.out_idx += 1;
                return self.finish_sample(s, self.wsola.out_src_step);
            }
            self.wsola.reset();
            self.wsola_was_active = false;
        }

        let (x, src_delta) = if use_wsola {
            self.wsola_was_active = true;
            let inner = &mut self.inner;
            let in_ch = self.in_channels;
            let pending_r = &mut self.pending_r;
            let leveler = &mut self.leveler;
            self.wsola.next_sample(speed, |dst| {
                for slot in dst.iter_mut() {
                    match Self::pull_downmixed_sample(
                        inner,
                        in_ch,
                        pending_r,
                        leveler.as_deref_mut(),
                    ) {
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
                self.leveler.as_deref_mut(),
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
        if let Some(live) = self.leveler.as_deref_mut() {
            *live = StreamLeveler::new(self.sr, self.shared.is_replay_gain_enabled());
        }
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
    fn speed_switch_mid_frame_keeps_clock_and_channels() {
        let shared = Arc::new(EqShared::new([0.; 10], false));
        shared.set_pitch_preserve(true);
        let mut s = test_source([0.4, -0.2].repeat(48000), 2, 48000, &shared, false);
        assert_eq!(s.next(), Some(0.4));
        shared.set_speed(1.5);
        assert_eq!(s.next(), Some(-0.2));
        for _ in 0..12000 {
            assert!(s.next().unwrap() > 0.);
            assert!(s.next().unwrap() < 0.);
        }
        assert!(s.pos_ms.load(Ordering::Relaxed) > 300);
    }

    #[test]
    fn leaving_wsola_does_not_replay_first_hop() {
        let shared = Arc::new(EqShared::new([0.; 10], false));
        shared.set_pitch_preserve(true);
        shared.set_speed(1.5);
        let samples: Vec<_> = (0..8000).map(|x| x as f32 / 10000.).collect();
        let mut s = test_source(samples.clone(), 2, 48000, &shared, false);
        for (i, sample) in samples.into_iter().enumerate() {
            if i == 101 {
                shared.set_speed(1.0);
            }
            assert_eq!(s.next(), Some(sample));
        }
        assert!(s.next().is_none());
    }

    fn test_source(
        input: Vec<f32>,
        channels: u16,
        rate: u32,
        shared: &Arc<EqShared>,
        live: bool,
    ) -> EqSource<SamplesBuffer> {
        EqSource::with_base(
            SamplesBuffer::new(
                ChannelCount::new(channels).unwrap(),
                SampleRate::new(rate).unwrap(),
                input,
            ),
            shared.clone(),
            Arc::new(AtomicU64::new(0)),
            0.0,
            live,
        )
    }

    #[test]
    fn live_leveling_converges_without_tags_or_stereo_cancellation() {
        let shared = Arc::new(EqShared::new([0.0; 10], false));
        shared.set_replay_gain_enabled(true);
        let rate = 48_000usize;
        let mut prev_rms = 0.0f64;
        for (peak, expected_range) in [
            // 小音量（~-28.6 LUFS，输入 RMS=0.0283）：满档 +15 dB（5.62x）提振至 RMS ≈ 0.159
            (0.04f32, 0.15..=0.17),
            // 正常偏小音量（~-15.5 LUFS，输入 RMS=0.127）：温和提振至 ~-13 LUFS（RMS ≈ 0.17），绝不比原输入变小
            (0.18f32, 0.15..=0.19),
            // 正常标准音量（~-11.7 LUFS，输入 RMS=0.198）：保持在 0 dB 舒适直通区（RMS ≈ 0.198），不压低正常音量
            (0.28f32, 0.19..=0.21),
            // 大音量商业母带（~-5.1 LUFS，输入 RMS=0.424）：温和收敛（RMS ≈ 0.28..0.38），保持饱满且单调高于正常音量
            (0.60f32, 0.27..=0.39),
        ] {
            let input: Vec<f32> = (0..rate * 4)
                .flat_map(|i| {
                    let x = peak * (std::f32::consts::TAU * 440.0 * i as f32 / rate as f32).sin();
                    [x, -x]
                })
                .collect();
            let out: Vec<_> = test_source(input.clone(), 2, rate as u32, &shared, true).collect();
            assert_eq!(out.len(), input.len());
            assert_eq!(&out[..rate / 2], &input[..rate / 2]);
            assert!(out.chunks_exact(2).all(|p| p[0] == -p[1]));
            let tail = &out[6 * rate..];
            let rms =
                (tail.iter().map(|&x| (x as f64).powi(2)).sum::<f64>() / tail.len() as f64).sqrt();
            eprintln!("Input peak {peak}, output RMS {rms:.4}");
            assert!(
                expected_range.contains(&rms),
                "peak {peak}: output RMS {rms:.4} out of range {expected_range:?}"
            );
            assert!(
                rms >= prev_rms - 0.005,
                "loudness inverted! peak {peak} produced RMS {rms:.4} < previous {prev_rms:.4}"
            );
            prev_rms = rms;
        }
    }

    #[test]
    fn live_leveling_recovers_after_a_loud_intro() {
        let mut live = StreamLeveler::new(48_000.0, true);
        // 热闹片头（极端满幅方波 peak 0.6）：压制在 -7.5 dB 下限以内，不致压成细小声
        for _ in 0..72_000 {
            live.process(0.6, 0.6);
            live.process(-0.6, -0.6);
        }
        let loud_out = live.process(0.6, 0.6).0;
        assert!(
            (0.24..=0.45).contains(&loud_out),
            "loud intro output {loud_out}"
        );
        // 切入轻声解说（peak 0.03）：1.2s 相对门限切换后明显提振
        for _ in 0..72_000 {
            live.process(0.03, 0.03);
            live.process(-0.03, -0.03);
        }
        let quiet_out = live.process(0.03, 0.03).0;
        assert!(
            (0.10..=0.16).contains(&quiet_out),
            "quiet speech output {quiet_out}"
        );
        // 2s 静音后复位回 1.0x
        for _ in 0..96_000 {
            assert_eq!(live.process(0.0, 0.0), (0.0, 0.0));
        }
        assert!((live.process(0.1, 0.1).0 - 0.1).abs() < 0.01);
    }

    #[test]
    fn live_leveling_does_not_pump_down_on_periodic_drum_transients() {
        // 模拟带 120BPM 鼓点瞬态（每 0.5s 一次 10ms 满幅 1.0 鼓点）的正常视频人声/伴奏（主体 peak=0.16）：
        // 旧版因 0.32 追峰 + 0.96 覆盖慢速主增益会把主体人声越压越小；
        // 新版解耦快速限幅器应在限制鼓点 <=0.96 的同时，让主体人声保持提振（>= 原音量）而不塌陷。
        let mut live = StreamLeveler::new(48_000.0, true);
        let rate = 48_000usize;
        let mut body_in_sq = 0.0f64;
        let mut body_out_sq = 0.0f64;
        let mut body_n = 0usize;
        for i in 0..rate * 5 {
            let in_beat = (i % (rate / 2)) < (rate / 100); // 每 0.5s 出现 10ms 满幅瞬态
            let amp = if in_beat { 1.0f32 } else { 0.16f32 };
            let x = amp * (std::f32::consts::TAU * 440.0 * i as f32 / rate as f32).sin();
            let (yl, yr) = live.process(x, x);
            assert!(
                yl.abs() <= 0.9601 && yr.abs() <= 0.9601,
                "drum peak exceeded ceiling: {yl}"
            );
            // 取后 3 秒且鼓点结束 60ms 后的主体区间验证无音量塌陷
            if i >= rate * 2 && (i % (rate / 2)) >= (rate / 15) {
                body_in_sq += (x as f64) * (x as f64);
                body_out_sq += (yl as f64) * (yl as f64);
                body_n += 1;
            }
        }
        let in_rms = (body_in_sq / body_n as f64).sqrt();
        let out_rms = (body_out_sq / body_n as f64).sqrt();
        eprintln!("Dynamic track body RMS: in={in_rms:.4}, out={out_rms:.4}");
        assert!(
            out_rms >= in_rms * 1.05,
            "body loudness collapsed after drum transients: in={in_rms:.4}, out={out_rms:.4}"
        );
    }

    #[test]
    fn live_leveling_handles_toggle_seek_and_independent_tag_gain() {
        let shared = Arc::new(EqShared::new([0.0; 10], false));
        shared.set_track_replay_gain(6.0);
        let rate = 44_100;
        let input: Vec<_> = [0.01, -0.01].into_iter().cycle().take(6 * rate).collect();
        let mut eq = test_source(input.clone(), 1, rate as u32, &shared, true);
        assert!(eq.by_ref().take(rate).eq(input[..rate].iter().copied()));
        shared.set_replay_gain_enabled(true);
        let boosted = eq.nth(3 * rate - 1).unwrap().abs();
        assert!((0.05..=0.05621).contains(&boosted));
        eq.try_seek(Duration::ZERO).unwrap();
        assert_eq!(eq.next(), Some(0.01));
        assert!(eq.nth(2 * rate).unwrap().abs() > 0.05);
        shared.set_replay_gain_enabled(false);
        assert_eq!(eq.nth(rate).unwrap().abs(), 0.01);

        shared.set_replay_gain_enabled(true);
        let mut tagged = test_source(input, 1, rate as u32, &shared, false);
        assert!((tagged.next().unwrap() - 0.01995).abs() < 0.0001);
    }

    #[test]
    fn live_leveling_ignores_noise_and_limits_both_channels_on_a_spike() {
        let mut live = StreamLeveler::new(48_000.0, true);
        for _ in 0..48_000 {
            for x in [0.001, -0.001] {
                assert_eq!(live.process(x, x), (x, x));
            }
        }
        for _ in 0..48_000 {
            live.process(0.02, 0.02);
            live.process(-0.02, -0.02);
        }
        assert!(live.process(0.02, 0.02).0 > 0.1);
        assert_eq!(live.process(1.0, -0.5), (0.96, -0.48));
        live.set_enabled(false);
        for _ in 0..48_000 {
            live.process(1.0, -0.5);
        }
        assert_eq!(live.process(1.0, -0.5), (1.0, -0.5));
    }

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
            out.iter()
                .all(|&s| s.is_finite() && (-1.0..=1.0).contains(&s)),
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
