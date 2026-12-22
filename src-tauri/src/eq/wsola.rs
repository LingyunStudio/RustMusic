//! 实时相位锁定双声道 WSOLA 变速不变调处理器。

/// 实时相位锁定双声道 WSOLA（Waveform Similarity Overlap-Add）变速不变调处理器。
/// - `speed ≈ 1.0` 时完全旁路，零缓冲延迟、零算力消耗；
/// - 激活时所有工作缓冲预分配复用，音频回调热路径零堆分配；
/// - 升余弦互补交叉淡入淡出（`fade[k] + (1 - fade[k]) == 1.0`），`speed=1.0` 时严格恒等重建。
pub(super) struct WsolaStretcher {
    channels: usize,
    sr: u32,
    hop: usize,
    search: usize,
    fade: Vec<f32>,
    pub(super) in_buf: Vec<f32>,
    pub(super) in_start_frame: usize,
    tail: Vec<f32>,
    has_tail: bool,
    pub(super) out_buf: Vec<f32>,
    pub(super) out_idx: usize,
    /// 理想分析时钟与实际已消费帧之间的相位微调残差（确保局部对齐偏移永不累积成全局节奏漂移）
    drift: f64,
    /// 当前输出块中每输出一帧对应的真实源音频前进帧数（用于精确推进 pos_ms）
    pub(super) out_src_step: f64,
    input_eof: bool,
}

impl WsolaStretcher {
    pub(super) fn new(sr: u32, channels: usize) -> Self {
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

    pub(super) fn reconfigure_if_needed(&mut self, sr: u32, channels: usize) {
        let ch = channels.clamp(1, 2);
        let rate = sr.max(8_000);
        if self.sr != rate || self.channels != ch {
            *self = Self::new(rate, ch);
        }
    }

    pub(super) fn reset(&mut self) {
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
                self.out_src_step = (rem as f64) / (out_rem as f64);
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

    /// 直通前只排空尚未输出的整帧。合成块的前 hop 帧已经输出。
    pub(super) fn drain_unplayed(&mut self) {
        let start = (self.in_start_frame + if self.has_tail { self.hop } else { 0 })
            .saturating_mul(self.channels)
            .min(self.in_buf.len());
        self.in_buf.drain(..start);
        std::mem::swap(&mut self.in_buf, &mut self.out_buf);
        self.in_buf.clear();
        self.in_start_frame = 0;
        self.has_tail = false;
        self.out_idx = 0;
        self.drift = 0.0;
        self.out_src_step = 1.0;
        self.input_eof = false;
    }

    /// 取一个输出样本，同时在帧边界返回真实推进的源帧数增量
    #[inline]
    pub(super) fn next_sample<F>(&mut self, speed: f32, pull_frame: F) -> Option<(f32, f64)>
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
