//! symphonia 直连的文件解码源：用于 rodio 的 symphonia 包装层无法初始化的
//! fragmented MP4（B 站 DASH m4s 缓存，rodio 0.20.1 初始化时把 SeekError
//! 视为 unreachable 直接 panic）。本模块直接探针+解码，实现 rodio::Source；
//! seek 通过 open_at 跳包实现（demux 级，不解码，瞬时完成）；
//! 缓冲全部持久复用，不在音频回调线程分配内存（避免爆音）。

use std::fs::File;
use std::time::Duration;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

/// 连续解码失败上限（超过即判定文件损坏，停止产出样本）
const MAX_DECODE_ERRORS: u32 = 3;
/// refill 攒批目标（帧）：约 340ms@48kHz，摊薄音频线程的解码次数
const REFILL_TARGET_FRAMES: usize = 16_384;

pub struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    pending_packet: Option<symphonia::core::formats::Packet>,
    /// 包时间基（seek 跳包用）
    time_base: Option<symphonia::core::units::TimeBase>,
    /// 已解码待取的交错样本（持久缓冲，容量只增不减）
    buf: Vec<f32>,
    idx: usize,
    channels: u16,
    sample_rate: u32,
    total_frames: Option<u64>,
    /// 交错样本转换缓冲（按需重建，音频线程零分配）
    sbuf: Option<SampleBuffer<f32>>,
    /// sbuf 的容量/规格指纹（容量不足或规格变化时才重建）
    sbuf_cap: usize,
    sbuf_spec: (u32, usize),
    /// 已产出的帧数（诊断用）
    frames_out: u64,
    /// 文件是否已读到末尾
    eos: bool,
    errors: u32,
}

impl SymphoniaSource {
    /// 打开并探针文件（fragmented MP4 / 常规容器均可）；仅测试使用
    #[cfg(test)]
    pub fn open(path: &str) -> Result<Self, String> {
        Self::open_at(path, 0)
    }

    /// 打开本地文件并跳到指定位置：按包时间戳跳过（不解码），seek 瞬时完成。
    /// 若 skip_ms 越过最后一个包导致跳包触达 EOF，自动回退到末尾前 1.5s 重开，避免立刻触发播完切歌。
    pub fn open_at(path: &str, skip_ms: u64) -> Result<Self, String> {
        let ext = path.rsplit('.').next().unwrap_or("").to_string();
        let file = File::open(path).map_err(|e| {
            crate::i18n::pick(
                format!("打开音频文件失败: {e}"),
                format!("Failed to open audio file: {e}"),
            )
        })?;
        let src = Self::open_source(Box::new(file), &ext, skip_ms, true)?;
        let last_frame = src
            .total_frames
            .filter(|n| *n > 0)
            .unwrap_or(src.frames_out);
        if skip_ms > 0 && src.eos && last_frame > 0 && src.sample_rate > 0 {
            let last_ms = last_frame.saturating_mul(1000) / src.sample_rate as u64;
            let fallback_ms = last_ms.saturating_sub(1500);
            if fallback_ms < skip_ms {
                if let Ok(f2) = File::open(path) {
                    if let Ok(src2) = Self::open_source(Box::new(f2), &ext, fallback_ms, true) {
                        if !src2.buf.is_empty() {
                            return Ok(src2);
                        }
                    }
                }
            }
        }
        if src.eos && src.buf.is_empty() {
            return Err(crate::i18n::pick("没有有效音频帧", "No valid audio frames").into());
        }
        Ok(src)
    }

    /// 流式打开（边下边播）：数据源是阻塞式"会生长的文件"读取器，
    /// 读取越过下载前沿时由读取器内部等待，解码逻辑与本地文件完全一致。
    ///
    /// 优先以非寻址增量流模式打开：B 站 DASH fMP4（`ftyp + moov + sidx + moof/mdat...`）
    /// 与 faststart m4a 读完前几 KB 的 `moov` 即刻返回开播，避免 IsoMp4Reader 在可寻址模式下
    /// 扫描全文件 atom 一直阻塞到 100% 下载完成；仅当 `moov` 位于文件尾部导致非寻址打开失败时，
    /// 自动回退可寻址模式等待完整容器头。
    pub fn open_streaming(
        shared: std::sync::Arc<crate::streaming::StreamingDownload>,
        skip_ms: u64,
    ) -> Result<Self, String> {
        let generation = shared.reader_generation();
        let open_once = |target_ms: u64| -> Result<Self, String> {
            let unseekable = crate::streaming::StreamingFile::open_generation(
                shared.clone(),
                false,
                generation,
            )
            .map_err(|e| {
                crate::i18n::pick(
                    format!("打开下载缓存失败: {e}"),
                    format!("Failed to open download cache: {e}"),
                )
            })?;
            match Self::open_source(Box::new(unseekable), "", target_ms, false) {
                Ok(src) => Ok(src),
                Err(_) => {
                    // 回退：例如 moov 在尾部的非 faststart m4a，允许 seek 等待文件尾部 moov
                    let seekable = crate::streaming::StreamingFile::open_generation(
                        shared.clone(),
                        true,
                        generation,
                    )
                    .map_err(|e| {
                        crate::i18n::pick(
                            format!("打开下载缓存失败: {e}"),
                            format!("Failed to open download cache: {e}"),
                        )
                    })?;
                    Self::open_source(Box::new(seekable), "", target_ms, true)
                }
            }
        };
        let src = open_once(skip_ms)?;
        let last_frame = src
            .total_frames
            .filter(|n| *n > 0)
            .unwrap_or(src.frames_out);
        if skip_ms > 0 && src.eos && last_frame > 0 && src.sample_rate > 0 {
            let last_ms = last_frame.saturating_mul(1000) / src.sample_rate as u64;
            let fallback_ms = last_ms.saturating_sub(1500);
            if fallback_ms < skip_ms {
                if let Ok(src2) = open_once(fallback_ms) {
                    if !src2.buf.is_empty() {
                        return Ok(src2);
                    }
                }
            }
        }
        if src.eos && src.buf.is_empty() {
            return Err(crate::i18n::pick("没有有效音频帧", "No valid audio frames").into());
        }
        Ok(src)
    }

    fn open_source(
        src: Box<dyn MediaSource>,
        ext: &str,
        skip_ms: u64,
        can_seek: bool,
    ) -> Result<Self, String> {
        let mss = MediaSourceStream::new(src, Default::default());
        let mut hint = Hint::new();
        // 扩展名提示（m4s 等非标准扩展交给 hint）
        if !ext.is_empty() {
            hint.with_extension(ext);
        }
        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions {
                    // 启用无缝播放元数据裁剪（自动剥离 MP4/AAC iTunSMPB 与编码首尾填充静音帧）
                    enable_gapless: true,
                    ..Default::default()
                },
                &MetadataOptions::default(),
            )
            .map_err(|e| {
                crate::i18n::pick(
                    format!("音频容器解析失败: {e}"),
                    format!("Failed to parse audio container: {e}"),
                )
            })?;
        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| {
                crate::i18n::pick(
                    "音频文件中没有可解码的轨道",
                    "No decodable audio track in file",
                )
            })?
            .clone();
        let track_id = track.id;
        let params = &track.codec_params;
        let channels = params.channels.map(|c| c.count() as u16).unwrap_or(2);
        let sample_rate = params.sample_rate.unwrap_or(44_100);
        let time_base = params.time_base;
        let total_frames = params.n_frames.and_then(|n| {
            params.time_base.map(|tb| {
                // 时长必须含亚秒部分：Time.seconds 是整秒，丢掉 frac 会让
                // 总时长系统性地少算最多 1 秒（进度条/播完判定偏差）
                let t = tb.calc_time(n);
                ((t.seconds as f64 + t.frac) * sample_rate as f64) as u64
            })
        });
        let decoder = symphonia::default::get_codecs()
            .make(params, &DecoderOptions::default())
            .map_err(|e| {
                crate::i18n::pick(
                    format!("音频解码器创建失败: {e}"),
                    format!("Failed to create audio decoder: {e}"),
                )
            })?;
        let mut src = Self {
            format,
            decoder,
            track_id,
            pending_packet: None,
            time_base,
            buf: Vec::new(),
            idx: 0,
            channels,
            sample_rate,
            total_frames,
            sbuf: None,
            sbuf_cap: 0,
            sbuf_spec: (0, 0),
            frames_out: 0,
            eos: false,
            errors: 0,
        };
        // seek：可寻址文件优先走容器索引 O(1) 瞬时跳转（MP4 stts/stco），
        // 非寻址增量流（如边下边播 fMP4）或索引跳转失败时回退按包时间戳跳过（纯 demux，不解码）
        let mut packet_start = None;
        if skip_ms > 0 {
            let mut seek_done = false;
            if can_seek {
                let target_time = Time::new(skip_ms / 1000, (skip_ms % 1000) as f64 / 1000.0);
                if let Ok(seeked) = src.format.seek(
                    SeekMode::Accurate,
                    SeekTo::Time {
                        time: target_time,
                        track_id: Some(src.track_id),
                    },
                ) {
                    src.decoder.reset();
                    packet_start = Some(seeked.actual_ts);
                    let actual_ms = src
                        .time_base
                        .filter(|tb| tb.denom > 0)
                        .map(|tb| {
                            ((seeked.actual_ts as u128 * tb.numer as u128 * 1000)
                                / tb.denom as u128) as u64
                        })
                        .unwrap_or(skip_ms);
                    src.frames_out = actual_ms.saturating_mul(src.sample_rate as u64) / 1000;
                    seek_done = true;
                }
            }
            if !seek_done {
                let mut landed_ms: Option<u64> = None;
                // 最后一个见到的音频包位置：目标越过曲末时（跳包中途到 EOF），
                // 位置必须落在真实音频内——否则引擎以幻影位置起播、随即 EOS，
                // 被 monitor 误判成"自然播完"而自动切歌（表现为点进度条随机切歌）
                let mut last_ms: Option<u64> = None;
                loop {
                    let packet = match src.format.next_packet() {
                        Ok(p) if p.track_id() == src.track_id => p,
                        Ok(_) => continue, // 非音轨包，跳过
                        Err(_) => break,   // 到末尾
                    };
                    let ts = packet.ts();
                    // 毫秒要含亚秒部分：seconds*1000 会丢掉 <1s 的差异，
                    // skip_ms 落在包间隙时误跳到下一包（~1s 误差）。
                    // 直接 ts × numer × 1000 / denom，u128 防溢出
                    let ms = src
                        .time_base
                        .filter(|tb| tb.denom > 0)
                        .map(|tb| {
                            ((ts as u128 * tb.numer as u128 * 1000) / tb.denom as u128) as u64
                        })
                        .unwrap_or(skip_ms);
                    last_ms = Some(ms);
                    let contains_target = src.time_base.is_some_and(|tb| {
                        tb.denom > 0
                            && (ts.saturating_add(packet.dur()) as u128 * tb.numer as u128 * 1000)
                                > skip_ms as u128 * tb.denom as u128
                    });
                    if ms >= skip_ms || contains_target {
                        packet_start = Some(ts);
                        src.pending_packet = Some(packet);
                        landed_ms = Some(ms);
                        break;
                    }
                }
                // frames_out 按实际落点（首个保留包的时间戳）起算：
                // 引擎报告的播放位置才与真实音频位置对齐（理想 skip_ms 有偏差）
                if landed_ms.is_none() {
                    src.eos = true;
                }
                src.frames_out = match landed_ms.or(last_ms) {
                    Some(ms) => ms.saturating_mul(src.sample_rate as u64) / 1000,
                    None => skip_ms.saturating_mul(src.sample_rate as u64) / 1000,
                };
            }
        }
        // 保留首包，让 EQ 与设备协商使用解码器的实际声道数。
        while src.buf.is_empty() && src.decode_one() {}
        if src.buf.is_empty() && skip_ms == 0 {
            return Err(crate::i18n::pick("没有有效音频帧", "No valid audio frames").into());
        }
        if sample_rate != src.sample_rate && sample_rate > 0 {
            src.total_frames = src
                .total_frames
                .map(|n| n * src.sample_rate as u64 / sample_rate as u64);
        }
        // 容器定位只能跳到包头。按真实采样率丢弃包内位于目标之前的整帧，
        // 同时保留原始时间戳精度，避免 ALAC 等长包格式回跳几十毫秒。
        if let (Some(ts), Some(tb)) = (packet_start, src.time_base.filter(|tb| tb.denom > 0)) {
            let rate = src.sample_rate as u128;
            let first = (ts as u128 * tb.numer as u128 * rate / tb.denom as u128) as u64;
            let target = (skip_ms as u128 * rate / 1000) as u64;
            let channels = src.channels.max(1) as usize;
            let buffered = (src.buf.len() / channels) as u64;
            src.frames_out = first.saturating_add(buffered);
            let trim = target.saturating_sub(first);
            if trim < buffered {
                src.idx = trim as usize * channels;
            }
        }
        Ok(src)
    }

    pub fn start_ms(&self) -> u64 {
        let buffered = self.buf.len().saturating_sub(self.idx) as u64 / self.channels.max(1) as u64;
        self.frames_out
            .saturating_sub(buffered)
            .saturating_mul(1000)
            / self.sample_rate.max(1) as u64
    }

    /// 已解码的帧数（诊断用）
    #[allow(dead_code)]
    pub fn frames_decoded(&self) -> u64 {
        self.frames_out
    }

    /// 解码音频包并追加到持久缓冲。返回 false = 到末尾或不可恢复。
    fn decode_one(&mut self) -> bool {
        loop {
            if self.eos {
                return false;
            }
            let packet = match self
                .pending_packet
                .take()
                .map(Ok)
                .unwrap_or_else(|| self.format.next_packet())
            {
                Ok(p) => p,
                Err(SymphoniaError::ResetRequired) | Err(SymphoniaError::IoError(_)) => {
                    // isomp4 到末尾表现为 IoError(UnexpectedEof)
                    self.eos = true;
                    return false;
                }
                Err(e) => {
                    eprintln!("[symdec] 读取音频包失败: {e}");
                    self.eos = true;
                    return false;
                }
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    self.errors = 0;
                    let spec = *decoded.spec();
                    self.channels = spec.channels.count() as u16;
                    self.sample_rate = spec.rate;
                    let frames = decoded.frames() as u64;
                    // SampleBuffer 持久复用，只在容量不足/规格变化时重建
                    //（此前每个包 new 一次 ≈ 8-9KB 堆分配，正是文件头注释
                    // 声称要避免的音频线程周期性 malloc/free）
                    let need_frames = decoded.capacity();
                    let ch_count = spec.channels.count();
                    let need_samples = need_frames * ch_count;
                    let spec_fp = (spec.rate, ch_count);
                    if self.sbuf.is_none()
                        || self.sbuf_cap < need_samples
                        || self.sbuf_spec != spec_fp
                    {
                        self.sbuf = Some(SampleBuffer::<f32>::new(need_frames as u64, spec));
                        self.sbuf_cap = need_samples;
                        self.sbuf_spec = spec_fp;
                    }
                    if let Some(sbuf) = self.sbuf.as_mut() {
                        sbuf.copy_interleaved_ref(decoded);
                        self.frames_out += frames;
                        self.buf.extend_from_slice(sbuf.samples());
                    }
                    return true;
                }
                Err(SymphoniaError::DecodeError(e)) => {
                    // 单包解码失败可跳过（B 站流末尾偶有坏包），连续失败才放弃
                    self.errors += 1;
                    eprintln!("[symdec] 解码错误（ts={}）: {e}", packet.ts());
                    if self.errors >= MAX_DECODE_ERRORS {
                        self.eos = true;
                        return false;
                    }
                    continue;
                }
                Err(e) => {
                    eprintln!("[symdec] 解码终止: {e}");
                    self.eos = true;
                    return false;
                }
            }
        }
    }

    /// 缓冲不足时连续解码至目标量（摊薄音频线程上的调用次数）
    fn refill(&mut self) -> bool {
        if self.eos {
            return false;
        }
        while self.buf.len() < REFILL_TARGET_FRAMES * self.channels.max(1) as usize {
            if !self.decode_one() {
                break;
            }
        }
        !self.buf.is_empty()
    }
}

impl Iterator for SymphoniaSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.idx >= self.buf.len() {
            self.buf.clear();
            self.idx = 0;
            if !self.refill() {
                return None;
            }
        }
        let s = self.buf[self.idx];
        self.idx += 1;
        Some(s)
    }
}

impl rodio::Source for SymphoniaSource {
    fn current_span_len(&self) -> Option<usize> {
        // rodio::Source 约定返回当前 span 的剩余采样数（而非帧数），
        // 尚无已解码缓冲且未到 EOF 时返回 None 表示流继续
        let remaining = self.buf.len().saturating_sub(self.idx);
        if self.eos && remaining == 0 {
            Some(0)
        } else if remaining == 0 {
            None
        } else {
            Some(remaining)
        }
    }

    fn channels(&self) -> rodio::ChannelCount {
        rodio::ChannelCount::new(self.channels).unwrap_or(rodio::ChannelCount::new(2).unwrap())
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        rodio::SampleRate::new(self.sample_rate).unwrap_or(rodio::SampleRate::new(48000).unwrap())
    }

    fn total_duration(&self) -> Option<Duration> {
        if self.sample_rate == 0 {
            return None;
        }
        self.total_frames
            .map(|f| Duration::from_secs_f64(f as f64 / self.sample_rate as f64))
    }
}

#[cfg(test)]
mod tests {
    use super::SymphoniaSource;
    use rodio::Source;

    // 256ms 静音，ffmpeg -f lavfi -i anullsrc=r=48000:cl=<layout> -t 0.256
    // -fflags +bitexact -flags:a +bitexact -c:a <codec> -movflags +faststart ...
    // 无需系统解码器、真实输出设备或联网。
    #[test]
    fn first_packet_sets_channels_before_eq_and_seek_trims_whole_frames() {
        for (name, channels) in [("mono-aac", 1), ("mono-alac", 1), ("5.1-alac", 6)] {
            let path = format!(
                "{}/tests/fixtures/silence-{name}.m4a",
                env!("CARGO_MANIFEST_DIR")
            );
            let full = SymphoniaSource::open(&path).unwrap();
            assert_eq!(full.channels().get(), channels, "{name}");
            assert_eq!(full.sample_rate().get(), 48000);
            let frames = full.count() / usize::from(channels);
            assert!((12288..=13312).contains(&frames), "{name}: {frames}");
            let seek = SymphoniaSource::open_at(&path, 100).unwrap();
            assert_eq!(seek.start_ms(), 100);
            assert_eq!(
                seek.count() / usize::from(channels),
                frames - 4800,
                "{name}"
            );
        }
    }

    #[test]
    fn past_end_seek_reopens_with_the_actual_start_position() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/silence-mono-alac.m4a"
        );
        let seek = SymphoniaSource::open_at(path, 3000).unwrap();
        assert_eq!(seek.start_ms(), 0);
        assert_eq!(seek.count(), 12288);
    }

    #[test]
    fn streaming_past_end_seek_falls_back_instead_of_eos() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/silence-mono-alac.m4a"
        );
        let bytes = std::fs::read(path).unwrap();
        let dir = std::env::temp_dir().join(format!("rustmusic-symdec-stream-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let part = dir.join("mono.part");
        let dest = dir.join("mono.m4a");
        std::fs::write(&part, &bytes).unwrap();
        let shared = crate::streaming::StreamingDownload::new(part.clone(), dest.clone());
        shared.set_mp4(true);
        shared.finish(true, bytes.len() as u64);
        let seek = SymphoniaSource::open_streaming(shared, 3000).unwrap();
        assert_eq!(seek.start_ms(), 0);
        assert_eq!(seek.count(), 12288);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
