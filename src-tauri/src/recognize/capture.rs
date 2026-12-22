//! 系统播放音频（Loopback）与麦克风实时采集模块。
//!
//! - Windows：通过 WASAPI 共享模式 Loopback 直接采集本机正在播放的声音（含任意浏览器、
//!   视频、游戏或播放器输出），亦可选切换为麦克风输入；优先使用系统自动重采样到 16kHz 单声道，
//!   若声卡驱动不支持则回退原生 mix format + 纯 Rust 线性重采样。
//! - 非 Windows 平台：编译期提供干净占位实现，保证跨平台 CI 通过。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::shazam::TARGET_SAMPLE_RATE;

/// 采集来源：loopback = 本机播放音频（默认）；mic = 麦克风
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CaptureMode {
    Loopback,
    Mic,
}

impl CaptureMode {
    pub fn from_str(s: &str) -> Self {
        if s.eq_ignore_ascii_case("mic") {
            Self::Mic
        } else {
            Self::Loopback
        }
    }
}

/// 采集实时进度回调（供前端绘制动态声波与倒计时）
#[derive(Clone, Debug)]
pub struct CaptureTick {
    /// 当前瞬时音量电平（0.0 ~ 1.0）
    pub level: f32,
    /// 已采集时长（毫秒）
    pub elapsed_ms: u64,
    /// 当前累计有效非静音时长（毫秒）
    pub active_ms: u64,
    /// 当前是否检测到声音
    pub has_signal: bool,
}

/// 将单声道 f32 采样重采样到 16kHz i16（降采样时带汉宁窗低通抗混叠滤波，避免高频折叠污染指纹频谱）
pub fn downmix_and_resample_to_16k(
    mono_f32: &[f32],
    src_rate: u32,
    out: &mut Vec<i16>,
    frac_pos: &mut f64,
) {
    if mono_f32.is_empty() || src_rate == 0 {
        return;
    }
    if src_rate == TARGET_SAMPLE_RATE {
        out.reserve(mono_f32.len());
        for &s in mono_f32 {
            out.push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
        }
        return;
    }
    let step = (src_rate as f64) / (TARGET_SAMPLE_RATE as f64);
    let len = mono_f32.len();
    let est = ((len as f64) / step).ceil() as usize + 1;
    out.reserve(est);

    if step > 1.05 {
        // 降采样（如 44.1kHz / 48kHz / 96kHz → 16kHz）：用截断汉宁窗 sinc 核做抗混叠低通滤波
        // 截止频率 0.45 / step（对应 7.2kHz），半宽 3 * ceil(step) 足够抑制 8kHz 以上混叠
        let half_w = ((step * 2.5).ceil() as isize).clamp(3, 16);
        let cutoff = 0.45 / step;
        while *frac_pos < len as f64 {
            let center = *frac_pos;
            let i_center = center.floor() as isize;
            let mut acc = 0.0f64;
            let mut wsum = 0.0f64;
            for d in -half_w..=half_w {
                let idx = (i_center + d).clamp(0, (len - 1) as isize) as usize;
                let x = (i_center + d) as f64 - center;
                let norm = x / (half_w as f64 + 1.0);
                if norm.abs() >= 1.0 {
                    continue;
                }
                let sinc = if x.abs() < 1e-9 {
                    2.0 * cutoff
                } else {
                    (2.0 * std::f64::consts::PI * cutoff * x).sin()
                        / (std::f64::consts::PI * x)
                };
                let win = 0.5 * (1.0 + (std::f64::consts::PI * norm).cos());
                let w = sinc * win;
                acc += (mono_f32[idx] as f64) * w;
                wsum += w;
            }
            let v = if wsum.abs() > 1e-9 { acc / wsum } else { 0.0 };
            out.push((v.clamp(-1.0, 1.0) * 32767.0).round() as i16);
            *frac_pos += step;
        }
    } else {
        while *frac_pos < len as f64 {
            let i0 = *frac_pos as usize;
            let frac = *frac_pos - (i0 as f64);
            let s0 = mono_f32[i0];
            let s1 = if i0 + 1 < len { mono_f32[i0 + 1] } else { s0 };
            let v = s0 + (s1 - s0) * (frac as f32);
            out.push((v.clamp(-1.0, 1.0) * 32767.0).round() as i16);
            *frac_pos += step;
        }
    }
    *frac_pos -= len as f64;
}

/// 计算一段 16kHz i16 采样的归一化音量电平（0.0 ~ 1.0）
fn rms_level(samples: &[i16]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let x = (s as f64) / 32768.0;
            x * x
        })
        .sum();
    let rms = (sum_sq / (samples.len() as f64)).sqrt();
    // 对数/开方压缩，让常规听歌音量在 0.25~0.9 区间有生动起伏
    ((rms * 4.5).sqrt()).clamp(0.0, 1.0) as f32
}

#[cfg(windows)]
pub fn capture_stream<F, C>(
    mode: CaptureMode,
    max_duration: Duration,
    stop: Arc<AtomicBool>,
    mut on_tick: F,
    mut on_chunk: C,
) -> Result<Vec<i16>, String>
where
    F: FnMut(CaptureTick),
    C: FnMut(&[i16]) -> bool,
{
    use std::collections::VecDeque;
    use wasapi::{DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};
    let safe_err = |what: &str, e: &wasapi::WasapiError| -> String {
        if let wasapi::WasapiError::Windows(we) = e {
            format!("{what}（HRESULT 0x{:08X}）", we.code().0 as u32)
        } else {
            what.to_string()
        }
    };
    let _com = crate::wasapi_out::ComGuard::new();

    let dev_dir = match mode {
        CaptureMode::Loopback => Direction::Render,
        CaptureMode::Mic => Direction::Capture,
    };
    let device = DeviceEnumerator::new()
        .and_then(|e| e.get_default_device(dev_dir))
        .map_err(|e| {
            safe_err(
                match mode {
                    CaptureMode::Loopback => crate::i18n::pick(
                        "找不到默认音频输出设备，无法监听本机播放音频",
                        "Default audio output device not found for loopback capture",
                    ),
                    CaptureMode::Mic => crate::i18n::pick(
                        "找不到默认麦克风设备",
                        "Default microphone device not found",
                    ),
                },
                &e,
            )
        })?;

    // IAudioClient::SetEventHandle 契约要求事件句柄晚于 IAudioClient 释放（Rust 逆序 Drop）
    let mut h_event_slot: Option<wasapi::Handle> = None;
    let mut audio_client = device
        .get_iaudioclient()
        .map_err(|e| safe_err("打开音频设备客户端失败", &e))?;

    let desired = WaveFormat::new(
        16,
        16,
        SampleType::Int,
        TARGET_SAMPLE_RATE as usize,
        1,
        None,
    );
    let (def_period, _) = audio_client
        .get_device_period()
        .unwrap_or((100_000, 100_000));
    let buffer_period = def_period.max(200_000); // >= 20ms

    // 优先使用系统自动重采样到 16kHz 单声道 i16；驱动不支持时回退原生 mix format 手动重采样
    let (fmt, using_native_mix) = match audio_client.initialize_client(
        &desired,
        Direction::Capture,
        StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns: buffer_period,
        },
        None,
    ) {
        Ok(()) => (desired, false),
        Err(_) => {
            // 需要重新拿一个干净的 IAudioClient，避免部分驱动在 Initialize 失败后状态脏掉
            audio_client = device
                .get_iaudioclient()
                .map_err(|e| safe_err("重建音频设备客户端失败", &e))?;
            let mix = audio_client
                .get_mixformat()
                .map_err(|e| safe_err("读取音频设备混音格式失败", &e))?;
            audio_client
                .initialize_client(
                    &mix,
                    Direction::Capture,
                    StreamMode::EventsShared {
                        autoconvert: false,
                        buffer_duration_hns: buffer_period,
                    },
                    None,
                )
                .map_err(|e| safe_err("初始化音频监听会话失败", &e))?;
            (mix, true)
        }
    };

    let h_event = h_event_slot.insert(
        audio_client
            .set_get_eventhandle()
            .map_err(|e| safe_err("创建音频采集事件句柄失败", &e))?,
    );
    let capture_client = audio_client
        .get_audiocaptureclient()
        .map_err(|e| safe_err("获取音频采集接口失败", &e))?;

    audio_client
        .start_stream()
        .map_err(|e| safe_err("启动本机音频监听失败", &e))?;

    let block_align = fmt.get_blockalign() as usize;
    let channels = fmt.get_nchannels().max(1) as usize;
    let src_rate = fmt.get_samplespersec();
    let sample_type = fmt.get_subformat().unwrap_or(SampleType::Float);
    let bits_per_sample = fmt.get_bitspersample();

    let mut raw_queue: VecDeque<u8> = VecDeque::with_capacity(block_align * 2048);
    let mut pcm_16k: Vec<i16> =
        Vec::with_capacity((TARGET_SAMPLE_RATE as usize) * (max_duration.as_secs() as usize + 1));
    let mut mono_buf: Vec<f32> = Vec::with_capacity(2048);
    let mut frac_pos = 0.0f64;

    let started = Instant::now();
    let mut last_tick = Instant::now();
    let mut active_samples: usize = 0;

    let mut result = Ok(());
    while started.elapsed() < max_duration && !stop.load(Ordering::Acquire) {
        // 50ms 短超时：静音期也能及时响应取消与刷新电平动画
        let _ = h_event.wait_for_event(50);
        if stop.load(Ordering::Acquire) {
            break;
        }

        let mut got_new_start = pcm_16k.len();
        loop {
            let next_frames = match capture_client.get_next_packet_size() {
                Ok(Some(n)) if n > 0 => n,
                _ => break,
            };
            raw_queue.clear();
            match capture_client.read_from_device_to_deque(&mut raw_queue) {
                Ok(flags) => {
                    if flags.flags.silent {
                        // 静音帧：在 loopback 中系统无声时不推入无效静音，避免稀释特征窗口
                        let _ = next_frames;
                        continue;
                    }
                    let bytes: Vec<u8> = raw_queue.drain(..).collect();
                    let frames = bytes.len() / block_align.max(1);
                    if frames == 0 {
                        continue;
                    }
                    if !using_native_mix {
                        pcm_16k.reserve(frames);
                        for chunk in bytes.chunks_exact(2) {
                            pcm_16k.push(i16::from_le_bytes([chunk[0], chunk[1]]));
                        }
                    } else {
                        mono_buf.clear();
                        mono_buf.reserve(frames);
                        let bps = (bits_per_sample / 8).max(1) as usize;
                        for f in 0..frames {
                            let f_off = f * block_align;
                            let mut acc = 0.0f32;
                            for ch in 0..channels {
                                let off = f_off + ch * bps;
                                if off + bps > bytes.len() {
                                    break;
                                }
                                let s = match (sample_type, bits_per_sample) {
                                    (SampleType::Float, 32) => f32::from_le_bytes([
                                        bytes[off],
                                        bytes[off + 1],
                                        bytes[off + 2],
                                        bytes[off + 3],
                                    ]),
                                    (SampleType::Int, 16) => {
                                        (i16::from_le_bytes([bytes[off], bytes[off + 1]]) as f32)
                                            / 32768.0
                                    }
                                    (SampleType::Int, 32) => {
                                        (i32::from_le_bytes([
                                            bytes[off],
                                            bytes[off + 1],
                                            bytes[off + 2],
                                            bytes[off + 3],
                                        ]) as f32)
                                            / 2147483648.0
                                    }
                                    (SampleType::Int, 24) => {
                                        let v = ((bytes[off] as i32)
                                            | ((bytes[off + 1] as i32) << 8)
                                            | ((bytes[off + 2] as i32) << 16))
                                            << 8
                                            >> 8;
                                        (v as f32) / 8388608.0
                                    }
                                    _ => 0.0,
                                };
                                acc += s;
                            }
                            mono_buf.push(acc / (channels as f32));
                        }
                        downmix_and_resample_to_16k(&mono_buf, src_rate, &mut pcm_16k, &mut frac_pos);
                    }
                }
                Err(e) => {
                    result = Err(safe_err("读取音频流失败", &e));
                    break;
                }
            }
        }
        if result.is_err() {
            break;
        }

        let recent = &pcm_16k[got_new_start..];
        let level = rms_level(recent);
        let has_signal = level > 0.025;
        if active_samples == 0 && !has_signal {
            // 尚未检测到有效声音：丢弃前导静音（例如先点识曲再切去点播放，或空闲音频流输出全零），
            // 避免前导静音稀释前几秒的指纹特征窗口
            pcm_16k.truncate(got_new_start);
        } else if has_signal {
            active_samples += recent.len();
        }
        got_new_start = pcm_16k.len();
        let _ = got_new_start;

        if last_tick.elapsed() >= Duration::from_millis(65) {
            last_tick = Instant::now();
            on_tick(CaptureTick {
                level,
                elapsed_ms: started.elapsed().as_millis() as u64,
                active_ms: ((active_samples as u64) * 1000) / (TARGET_SAMPLE_RATE as u64),
                has_signal,
            });
        }

        // 若上层已提早识曲成功则立即停止采集
        if !pcm_16k.is_empty() && on_chunk(&pcm_16k) {
            break;
        }
    }

    let _ = audio_client.stop_stream();
    result?;
    Ok(pcm_16k)
}

#[cfg(not(windows))]
pub fn capture_stream<F, C>(
    _mode: CaptureMode,
    _max_duration: Duration,
    _stop: Arc<AtomicBool>,
    _on_tick: F,
    _on_chunk: C,
) -> Result<Vec<i16>, String>
where
    F: FnMut(CaptureTick),
    C: FnMut(&[i16]) -> bool,
{
    Err(crate::i18n::pick(
        "当前操作系统暂不支持系统音频内录识曲（目前支持 Windows 本机音频监听）",
        "System audio loopback capture is currently supported on Windows only",
    )
    .into())
}
