//! 纯 Rust 音频指纹生成与听歌识曲（Shazam 兼容星座图算法，零新增依赖）。
//!
//! 输入：16kHz 单声道 `i16` PCM（建议 4~8 秒）。
//! 流程：2048 点汉宁窗 FFT（步长 128 采样点）→ 频域/时域局部极大值扩散 →
//! 4 频段星座峰提取与抛物线插值 → 48 字节头 + IEEE CRC32 + TLV 二进制编码 →
//! 请求 Shazam 匿名发现接口返回曲名、歌手、专辑与封面。

use base64::Engine as _;
use serde::Serialize;
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::time::Duration;

pub const TARGET_SAMPLE_RATE: u32 = 16_000;
const FFT_SIZE: usize = 2048;
const HOP_SIZE: usize = 128;
const RING_CAP: usize = 256;
const HALF_FFT: usize = FFT_SIZE / 2 + 1; // 1025

/// 识曲返回的原始曲目信息（随后再匹配网易云 / QQ / 酷狗三源可播条目）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecognizedMeta {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
}

#[derive(Clone, Copy, Debug)]
struct FrequencyPeak {
    fft_pass_number: u32,
    peak_magnitude: u16,
    corrected_peak_freq_bin: u16,
}

/// 生成 2048 点对称汉宁窗（与 SongRec/Shazam 一致：`hanning(2050)[1..2049]`）
fn hanning_window() -> Vec<f64> {
    let m = FFT_SIZE + 2; // 2050
    (1..=FFT_SIZE)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * (i as f64) / ((m - 1) as f64)).cos()))
        .collect()
}

/// 原地基-2 Cooley-Tukey FFT（N 必须为 2 的幂；2048 点单帧 < 0.1ms）
pub(crate) fn fft_in_place(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    // 位反转重排
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    // 蝶形运算
    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let ang = -2.0 * PI / (len as f64);
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let mut i = 0usize;
        while i < n {
            let mut w_re = 1.0f64;
            let mut w_im = 0.0f64;
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let v_re = re[i + k + half] * w_re - im[i + k + half] * w_im;
                let v_im = re[i + k + half] * w_im + im[i + k + half] * w_re;
                re[i + k] = u_re + v_re;
                im[i + k] = u_im + v_im;
                re[i + k + half] = u_re - v_re;
                im[i + k + half] = u_im - v_im;
                let next_w_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_w_re;
            }
            i += len;
        }
        len <<= 1;
    }
}

/// 标准 IEEE 802.3 CRC32（纯 Rust，免额外依赖）
fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// 对 16kHz PCM 做自动增益归一化（AGC）：
/// 低音量系统回录或 5.1/7.1 声道降混后信号偏小时，放大到合理幅度，
/// 避免 Shazam 的 `1/64` 能量门槛漏检真实音乐峰值。
fn normalize_pcm_16k(samples: &[i16]) -> Vec<i16> {
    let peak = samples
        .iter()
        .map(|&s| (s as i32).abs())
        .max()
        .unwrap_or(0);
    // 静音或极微弱底噪不放大；音量已足够大（>= 12000）也不做多余缩放
    if peak < 120 || peak >= 12_000 {
        return samples.to_vec();
    }
    let gain = (24_000.0 / (peak as f64)).min(24.0);
    samples
        .iter()
        .map(|&s| ((s as f64) * gain).clamp(-32767.0, 32767.0).round() as i16)
        .collect()
}

/// 从 16kHz 单声道 i16 PCM 生成 Shazam `.sig` Base64 Data URI 与采样时长（毫秒）
pub fn build_signature_uri(samples_16k: &[i16]) -> Result<(String, u64, usize), String> {
    if samples_16k.len() < TARGET_SAMPLE_RATE as usize {
        return Err(crate::i18n::pick("采集到的音频过短", "Captured audio is too short").into());
    }
    // 最多取 12 秒（Shazam 单次签名上限约 12 秒）
    let max_samples = (TARGET_SAMPLE_RATE as usize) * 12;
    let raw_slice = if samples_16k.len() > max_samples {
        &samples_16k[samples_16k.len() - max_samples..]
    } else {
        samples_16k
    };
    let normalized = normalize_pcm_16k(raw_slice);
    let slice = normalized.as_slice();

    let window = hanning_window();
    let mut ring_pcm = vec![0i16; FFT_SIZE];
    let mut ring_pcm_pos = 0usize;

    let mut fft_outputs: Vec<Vec<f64>> = vec![vec![0.0; HALF_FFT]; RING_CAP];
    let mut fft_pos = 0usize;
    let mut fft_count = 0usize;

    let mut spread_outputs: Vec<Vec<f64>> = vec![vec![0.0; HALF_FFT]; RING_CAP];
    let mut spread_pos = 0usize;
    let mut spread_count = 0usize;

    let mut band_peaks: BTreeMap<u32, Vec<FrequencyPeak>> = BTreeMap::new();
    let mut re = vec![0.0f64; FFT_SIZE];
    let mut im = vec![0.0f64; FFT_SIZE];

    let chunks = slice.len() / HOP_SIZE;
    for c in 0..chunks {
        let base = c * HOP_SIZE;
        // 写入 128 采样点到 2048 环形缓冲
        for &s in &slice[base..base + HOP_SIZE] {
            ring_pcm[ring_pcm_pos] = s;
            ring_pcm_pos = (ring_pcm_pos + 1) % FFT_SIZE;
        }
        // 按时间顺序取出 2048 点并乘汉宁窗
        for i in 0..FFT_SIZE {
            let idx = (ring_pcm_pos + i) % FFT_SIZE;
            re[i] = (ring_pcm[idx] as f64) * window[i];
            im[i] = 0.0;
        }
        fft_in_place(&mut re, &mut im);

        let cur_fft = &mut fft_outputs[fft_pos];
        for bin in 0..HALF_FFT {
            let mag_sq = (re[bin] * re[bin] + im[bin] * im[bin]) / ((1u32 << 17) as f64);
            cur_fft[bin] = mag_sq.max(1e-10);
        }
        let latest_fft_idx = fft_pos;
        fft_pos = (fft_pos + 1) % RING_CAP;
        fft_count += 1;

        // 频域扩散（相邻 3 bin 取最大）
        let mut spread_last = fft_outputs[latest_fft_idx].clone();
        for pos in 0..(HALF_FFT - 2) {
            let m = spread_last[pos]
                .max(spread_last[pos + 1])
                .max(spread_last[pos + 2]);
            spread_last[pos] = m;
        }
        // 时域扩散：反向更新 -1, -3, -6 帧
        for back in [1usize, 3, 6] {
            if spread_count >= back {
                let target_idx = (spread_pos + RING_CAP - back) % RING_CAP;
                let target = &mut spread_outputs[target_idx];
                for pos in 0..HALF_FFT {
                    if spread_last[pos] > target[pos] {
                        target[pos] = spread_last[pos];
                    }
                }
            }
        }
        spread_outputs[spread_pos] = spread_last;
        spread_pos = (spread_pos + 1) % RING_CAP;
        spread_count += 1;

        // 峰值识别（当积累满 46 帧后，回看 -46 帧）
        if fft_count >= 46 && spread_count >= 53 {
            let idx_m46 = (fft_pos + RING_CAP - 46) % RING_CAP;
            let idx_m49 = (spread_pos + RING_CAP - 49) % RING_CAP;
            let fft_m46 = &fft_outputs[idx_m46];
            let spread_m49 = &spread_outputs[idx_m49];
            let fft_pass_number = (fft_count - 46) as u32;

            for bin_pos in 10..1015usize {
                let val = fft_m46[bin_pos];
                if val < 1.0 / 64.0 || val < spread_m49[bin_pos - 1] {
                    continue;
                }
                let mut max_neighbor = 0.0f64;
                for offset in [-10isize, -7, -4, -3, 1, 2, 5, 8] {
                    let nb = (bin_pos as isize + offset) as usize;
                    if spread_m49[nb] > max_neighbor {
                        max_neighbor = spread_m49[nb];
                    }
                }
                if val <= max_neighbor {
                    continue;
                }
                let mut max_other = max_neighbor;
                for other_off in [
                    -53isize, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249,
                ] {
                    let t_idx =
                        ((spread_pos as isize + other_off).rem_euclid(RING_CAP as isize)) as usize;
                    let v = spread_outputs[t_idx][bin_pos - 1];
                    if v > max_other {
                        max_other = v;
                    }
                }
                if val <= max_other {
                    continue;
                }

                // 抛物线插值精细定位频率 bin 与幅值（对 log 后再下限钳制，与 Shazam 算法一致）
                let peak_mag = val.ln().max(1.0 / 64.0) * 1477.3 + 6144.0;
                let peak_before = fft_m46[bin_pos - 1].ln().max(1.0 / 64.0) * 1477.3 + 6144.0;
                let peak_after = fft_m46[bin_pos + 1].ln().max(1.0 / 64.0) * 1477.3 + 6144.0;
                let var1 = peak_mag * 2.0 - peak_before - peak_after;
                if var1.abs() < 1e-6 {
                    continue;
                }
                let var2 = (peak_after - peak_before) * 32.0 / var1;
                let corrected_bin = (bin_pos as i32) * 64 + (var2 as i32);
                if corrected_bin <= 0 || corrected_bin > u16::MAX as i32 {
                    continue;
                }
                let freq_hz = (corrected_bin as f64) * (16000.0 / 2.0 / 1024.0 / 64.0);
                let band_id = if (250.0..520.0).contains(&freq_hz) {
                    0u32
                } else if (520.0..1450.0).contains(&freq_hz) {
                    1u32
                } else if (1450.0..3500.0).contains(&freq_hz) {
                    2u32
                } else if (3500.0..=5500.0).contains(&freq_hz) {
                    3u32
                } else {
                    continue;
                };

                band_peaks.entry(band_id).or_default().push(FrequencyPeak {
                    fft_pass_number,
                    peak_magnitude: peak_mag.clamp(0.0, u16::MAX as f64) as u16,
                    corrected_peak_freq_bin: corrected_bin as u16,
                });
            }
        }
    }

    let total_peaks: usize = band_peaks.values().map(|v| v.len()).sum();
    if total_peaks < 8 {
        return Err(crate::i18n::pick(
            "未检测到足够的音乐特征（声音可能过小或为静音）",
            "Not enough musical features detected (audio may be silent or too quiet)",
        )
        .into());
    }

    // 序列化各频段 TLV
    let mut contents = Vec::<u8>::new();
    for (&band_id, peaks) in &band_peaks {
        if peaks.is_empty() {
            continue;
        }
        let mut band_buf = Vec::<u8>::new();
        let mut last_pass = 0u32;
        for p in peaks {
            let mut diff = p.fft_pass_number.saturating_sub(last_pass);
            if diff >= 255 {
                band_buf.push(0xFF);
                band_buf.extend_from_slice(&p.fft_pass_number.to_le_bytes());
                diff = 0;
            }
            band_buf.push(diff as u8);
            band_buf.extend_from_slice(&p.peak_magnitude.to_le_bytes());
            band_buf.extend_from_slice(&p.corrected_peak_freq_bin.to_le_bytes());
            last_pass = p.fft_pass_number;
        }
        let payload_len = band_buf.len() as u32;
        while band_buf.len() % 4 != 0 {
            band_buf.push(0);
        }
        contents.extend_from_slice(&(0x6003_0040u32 + band_id).to_le_bytes());
        contents.extend_from_slice(&payload_len.to_le_bytes());
        contents.extend_from_slice(&band_buf);
    }

    // 组装 48 字节固定头 + 8 字节外层 TLV + contents
    let size_minus_header = (contents.len() + 8) as u32;
    let num_samples_field = (slice.len() as u32).saturating_add((16000.0 * 0.24) as u32);
    let mut buf = Vec::with_capacity(56 + contents.len());
    buf.extend_from_slice(&0xCAFE_2580u32.to_le_bytes()); // magic1
    buf.extend_from_slice(&0u32.to_le_bytes()); // crc32 placeholder
    buf.extend_from_slice(&size_minus_header.to_le_bytes());
    buf.extend_from_slice(&0x9411_9C00u32.to_le_bytes()); // magic2
    buf.extend_from_slice(&[0u8; 12]); // void1
    buf.extend_from_slice(&(3u32 << 27).to_le_bytes()); // 16000Hz sample rate id = 3
    buf.extend_from_slice(&[0u8; 8]); // void2
    buf.extend_from_slice(&num_samples_field.to_le_bytes());
    buf.extend_from_slice(&((15u32 << 19) + 0x40000).to_le_bytes()); // 0x007c0000
    buf.extend_from_slice(&0x4000_0000u32.to_le_bytes());
    buf.extend_from_slice(&size_minus_header.to_le_bytes());
    buf.extend_from_slice(&contents);

    let crc = crc32_ieee(&buf[8..]);
    buf[4..8].copy_from_slice(&crc.to_le_bytes());

    let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
    let sample_ms = ((slice.len() as u64) * 1000) / (TARGET_SAMPLE_RATE as u64);
    Ok((format!("data:audio/vnd.shazam.sig;base64,{b64}"), sample_ms, total_peaks))
}

fn rand_uuid_v4() -> String {
    use rand::RngCore;
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0F) | 0x40;
    b[8] = (b[8] & 0x3F) | 0x80;
    format!(
        "{:02X}{:02X}{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

use std::sync::atomic::{AtomicU64, Ordering};

/// Shazam 全局限流冷却时间戳（Unix 秒）：避免高频触发 Apple 429
static SHAZAM_NEXT_ALLOWED_SECS: AtomicU64 = AtomicU64::new(0);

fn unix_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 当前是否处于 Shazam 冷却期
pub fn is_rate_limited() -> bool {
    unix_now_secs() < SHAZAM_NEXT_ALLOWED_SECS.load(Ordering::Acquire)
}

/// 将 16kHz 单声道 PCM 音频发送至 Shazam 发现接口进行曲目识别（带 429 冷却保护）
pub fn recognize_pcm_16k(samples_16k: &[i16]) -> Result<Option<RecognizedMeta>, String> {
    let now_s = unix_now_secs();
    if now_s < SHAZAM_NEXT_ALLOWED_SECS.load(Ordering::Acquire) {
        return Ok(None);
    }
    // 正常请求间隔至少 12 秒，避免被 Apple 风控
    SHAZAM_NEXT_ALLOWED_SECS.store(now_s + 12, Ordering::Release);

    let (uri, sample_ms, total_peaks) = build_signature_uri(samples_16k)?;
    let uuid1 = rand_uuid_v4();
    let uuid2 = rand_uuid_v4();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let url = format!(
        "https://amp.shazam.com/discovery/v5/zh-CN/CN/iphone/-/tag/{uuid1}/{uuid2}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3"
    );
    let body = serde_json::json!({
        "timezone": "Asia/Shanghai",
        "signature": {
            "uri": uri,
            "samplems": sample_ms,
        },
        "timestamp": now_ms,
        "context": {},
        "geolocation": {},
    });
    let payload = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    let resp = match crate::net::shared_agent()
        .post(&url)
        .set("Content-Type", "application/json")
        .set("Content-Language", "zh-CN")
        .set(
            "User-Agent",
            "Dalvik/2.1.0 (Linux; U; Android 10; Pixel 4 Build/QQ3A.200805.001)",
        )
        .timeout(Duration::from_secs(12))
        .send_string(&payload)
    {
        Ok(r) => r,
        Err(ureq::Error::Status(429, _)) => {
            // 遭遇 429：进入 5 分钟冷却并静默降级，避免反复报错打扰用户
            SHAZAM_NEXT_ALLOWED_SECS.store(unix_now_secs() + 300, Ordering::Release);
            eprintln!("[recognize] shazam HTTP 429, entering 5m cooldown");
            return Ok(None);
        }
        Err(e) => {
            let msg = crate::net::sanitize_err(&e);
            return Err(crate::i18n::pick(
                format!("识曲服务请求失败：{msg}"),
                format!("Recognition service request failed: {msg}"),
            ));
        }
    };
    let text = resp.into_string().map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        crate::i18n::pick(
            format!("识曲响应解析失败：{e}"),
            format!("Failed to parse recognition response: {e}"),
        )
    })?;
    if v.get("track").is_none() {
        eprintln!(
            "[recognize] shazam no match (peaks={total_peaks}, sample_ms={sample_ms}): {}",
            text.chars().take(300).collect::<String>()
        );
    }
    let Some(track) = v.get("track") else {
        return Ok(None);
    };
    let title = track
        .get("title")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        return Ok(None);
    }
    let artist = track
        .get("subtitle")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let cover = track
        .pointer("/images/coverarthq")
        .or_else(|| track.pointer("/images/coverart"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let mut album = String::new();
    if let Some(sections) = track.get("sections").and_then(|x| x.as_array()) {
        for sec in sections {
            if let Some(meta) = sec.get("metadata").and_then(|x| x.as_array()) {
                for m in meta {
                    let k = m.get("title").and_then(|x| x.as_str()).unwrap_or("");
                    if k.eq_ignore_ascii_case("Album") || k == "专辑" {
                        if let Some(val) = m.get("text").and_then(|x| x.as_str()) {
                            album = val.trim().to_string();
                            break;
                        }
                    }
                }
            }
            if !album.is_empty() {
                break;
            }
        }
    }
    Ok(Some(RecognizedMeta {
        title,
        artist,
        album,
        cover,
    }))
}
