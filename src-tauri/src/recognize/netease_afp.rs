//! 纯 Rust 网易云音乐音频指纹生成与识曲引擎（`hyai_1.2.0_client_1.0.0` 协议，零新增依赖）。
//!
//! 相比 Shazam，网易云原生指纹库对华语流行、抖音热歌、二次元/游戏 OST、翻唱及国内版权曲目
//! 命中率大幅领先，且国内直连延迟低、不易触发 429 限流；与 Shazam 组成双引擎协同。
//!
//! 流程：
//! 1. 16kHz 单声道 PCM → 抗混叠低通滤波 + 2:1 抽取到 8kHz `f32`
//! 2. 按服务端支持的时长档位（2/3/4/6/9/12/15s）自适应对齐长度
//! 3. 2048 点对称汉明窗 FFT（步长 160 = 20ms）→ 25..=1023 频段对数幅度谱
//! 4. 全局去均值 → 3×3 局部极大值 → ±10bin/±5帧干扰过滤 → ±30bin/±8帧竞争抑制
//! 5. 二进制序列化 → zlib 压缩 → PKCS#7 填充 → AES-128-ECB 加密 → Base64
//! 6. POST `https://interface.music.163.com/api/music/audio/match` 返回精确曲目信息

use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
use aes::Aes128;
use base64::Engine as _;
use flate2::{write::ZlibEncoder, Compression};
use std::f64::consts::PI;
use std::io::Write;
use std::time::Duration;

use super::shazam::{fft_in_place, RecognizedMeta};
use crate::netease::{NetAlbum, NetArtist, NetSong};

const AFP_SAMPLE_RATE: usize = 8_000;
const FFT_SIZE: usize = 2048;
const HOP_SIZE: usize = 160;
const BIN_START: usize = 25;
const BIN_END: usize = 1023; // inclusive
const NUM_BINS: usize = BIN_END - BIN_START + 1; // 999
const LOG_FLOOR: f32 = 1.119_209_3e-6;
const VERSION_STR: &[u8] = b"hyai_1.2.0_client_1.0.0";
const AES_KEY: &[u8; 16] = b"4B97221F27F02907";
const MATCH_URL: &str = "https://interface.music.163.com/api/music/audio/match";

/// 服务端校验允许的 duration 档位（秒）
const SUPPORTED_BUCKETS: &[usize] = &[2, 3, 4, 6, 9, 12, 15];

/// 网易云识曲命中结果：除通用元数据外还附带精确的网易云直达 `NetSong`
#[derive(Clone, Debug)]
pub struct NeteaseAfpHit {
    pub meta: RecognizedMeta,
    pub netease_song: Option<NetSong>,
}

/// 16kHz i16 单声道 → 8kHz f32（15 抽头汉宁窗 sinc 半带低通抗混叠滤波 + 2:1 抽取）
fn downsample_16k_to_8k(samples_16k: &[i16]) -> Vec<f32> {
    if samples_16k.len() < 2 {
        return Vec::new();
    }
    // 15 抽头低通 FIR（截止频率 0.44 * 8kHz ≈ 3520Hz，4kHz Nyquist 处大幅衰减）
    const TAPS: usize = 15;
    const HALF: usize = TAPS / 2;
    let mut kernel = [0.0f32; TAPS];
    let fc = 0.225f64; // 相对 16kHz 采样率，对应 3600Hz
    let mut sum = 0.0f64;
    for i in 0..TAPS {
        let n = (i as f64) - (HALF as f64);
        let sinc = if n.abs() < 1e-9 {
            2.0 * fc
        } else {
            (2.0 * PI * fc * n).sin() / (PI * n)
        };
        let win = 0.5 * (1.0 - (2.0 * PI * (i as f64) / ((TAPS - 1) as f64)).cos());
        let w = sinc * win;
        kernel[i] = w as f32;
        sum += w;
    }
    let inv = (1.0 / sum) as f32;
    for k in &mut kernel {
        *k *= inv;
    }

    let out_len = samples_16k.len() / 2;
    let mut out = Vec::with_capacity(out_len);
    let len = samples_16k.len();
    for o in 0..out_len {
        let center = o * 2;
        let mut acc = 0.0f32;
        for (k_idx, &coeff) in kernel.iter().enumerate() {
            let idx = (center as isize + k_idx as isize - HALF as isize)
                .clamp(0, (len - 1) as isize) as usize;
            acc += (samples_16k[idx] as f32 / 32768.0) * coeff;
        }
        out.push(acc);
    }
    out
}

/// 将 8kHz 音频按服务端 duration 规则对齐到合法区间（保留完整片段优先，间隙补零而非截断）
fn adapt_clip_8k(pcm_8k: &[f32]) -> Result<(Vec<f32>, usize), String> {
    let min_samples = (AFP_SAMPLE_RATE as f64 * 1.6) as usize;
    if pcm_8k.len() < min_samples {
        return Err(crate::i18n::pick("采集到的音频过短", "Captured audio is too short").into());
    }
    let max_samples = AFP_SAMPLE_RATE * 16;
    let slice = if pcm_8k.len() > max_samples {
        // 超出 16s 时取最新 16s
        &pcm_8k[pcm_8k.len() - max_samples..]
    } else {
        pcm_8k
    };
    let dur_sec = (slice.len() as f64) / (AFP_SAMPLE_RATE as f64);

    // 1. 若有支持档位在 ±1.0s 内，保留全部音频并选择最近档位（并列优先较大档位）
    let mut best_bucket: Option<(usize, f64)> = None;
    for &b in SUPPORTED_BUCKETS {
        let diff = (dur_sec - b as f64).abs();
        if diff <= 0.98 {
            match best_bucket {
                None => best_bucket = Some((b, diff)),
                Some((prev_b, prev_d)) => {
                    if diff < prev_d - 1e-6 || ((diff - prev_d).abs() <= 1e-6 && b > prev_b) {
                        best_bucket = Some((b, diff));
                    }
                }
            }
        }
    }
    if let Some((bucket, _)) = best_bucket {
        return Ok((slice.to_vec(), bucket));
    }

    // 2. 落在间隙（如 7.5s 处于 6+1=7 与 9-1=8 之间）：优先补零至相邻较高档位下界（b - 0.9s）
    for &b in SUPPORTED_BUCKETS {
        if (b as f64) > dur_sec {
            let target_sec = ((b as f64) - 0.9).max(dur_sec);
            let target_len = (target_sec * AFP_SAMPLE_RATE as f64).ceil() as usize;
            let mut padded = Vec::with_capacity(target_len);
            padded.extend_from_slice(slice);
            padded.resize(target_len, 0.0);
            return Ok((padded, b));
        }
    }

    Ok((slice.to_vec(), 15))
}

#[derive(Clone, Copy, Debug)]
struct AfpPeak {
    bin: i32,
    frame: i32,
    level: f32,
}

/// 生成 2048 点对称汉明窗
fn hamming_window() -> Vec<f64> {
    (0..FFT_SIZE)
        .map(|n| 0.54 - 0.46 * (2.0 * PI * (n as f64) / ((FFT_SIZE - 1) as f64)).cos())
        .collect()
}

/// 提取 `hyai_1.2.0` 星座峰并序列化为加密后的 Base64 指纹字符串
pub fn build_fingerprint(samples_16k: &[i16]) -> Result<(String, usize, usize), String> {
    let mut raw_8k = downsample_16k_to_8k(samples_16k);
    // 轻度自动增益：低音量回录或远场麦克风时放大到合理幅度，避免低频能量落到 LOG_FLOOR 下方
    let peak = raw_8k.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
    if peak > 1e-4 && peak < 0.25 {
        let gain = (0.75 / peak).min(32.0);
        for x in &mut raw_8k {
            *x = (*x * gain).clamp(-1.0, 1.0);
        }
    }
    let (pcm_8k, bucket_sec) = adapt_clip_8k(&raw_8k)?;
    if pcm_8k.len() < FFT_SIZE {
        return Err(crate::i18n::pick("采集到的音频过短", "Captured audio is too short").into());
    }

    let num_frames = (pcm_8k.len() - FFT_SIZE) / HOP_SIZE + 1;
    if num_frames < 5 {
        return Err(crate::i18n::pick("采集到的音频过短", "Captured audio is too short").into());
    }

    let window = hamming_window();
    let mut re = vec![0.0f64; FFT_SIZE];
    let mut im = vec![0.0f64; FFT_SIZE];

    // bin-major 矩阵：mat[b * num_frames + t]，b in 0..999 对应 FFT bin 25..=1023
    let mut mat = vec![0.0f32; NUM_BINS * num_frames];
    let mut sum_f64 = 0.0f64;

    for t in 0..num_frames {
        let base = t * HOP_SIZE;
        for i in 0..FFT_SIZE {
            re[i] = (pcm_8k[base + i] as f64) * window[i];
            im[i] = 0.0;
        }
        fft_in_place(&mut re, &mut im);
        for b in 0..NUM_BINS {
            let k = BIN_START + b;
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt() as f32;
            let v = mag.max(LOG_FLOOR).ln();
            mat[b * num_frames + t] = v;
            sum_f64 += v as f64;
        }
    }

    let mean = (sum_f64 / (mat.len() as f64)) as f32;
    for v in &mut mat {
        *v -= mean;
    }

    // 3×3 局部极大值扫描（命中峰后时间轴步进 +2，否则 +1）
    let mut cands: Vec<(usize, usize, f32)> = Vec::new();
    for b in 1..(NUM_BINS - 1) {
        let row_prev = (b - 1) * num_frames;
        let row_curr = b * num_frames;
        let row_next = (b + 1) * num_frames;
        let mut t = 1usize;
        while t + 1 < num_frames {
            let v = mat[row_curr + t];
            let is_max = v > 0.0
                && v >= mat[row_prev + t - 1]
                && v >= mat[row_prev + t]
                && v >= mat[row_prev + t + 1]
                && v >= mat[row_curr + t - 1]
                && v >= mat[row_curr + t + 1]
                && v >= mat[row_next + t - 1]
                && v >= mat[row_next + t]
                && v >= mat[row_next + t + 1]
                && (v > mat[row_prev + t - 1]
                    || v > mat[row_prev + t]
                    || v > mat[row_prev + t + 1]
                    || v > mat[row_curr + t - 1]
                    || v > mat[row_curr + t + 1]
                    || v > mat[row_next + t - 1]
                    || v > mat[row_next + t]
                    || v > mat[row_next + t + 1]);
            if is_max {
                cands.push((b, t, v));
                t += 2;
            } else {
                t += 1;
            }
        }
    }

    // 干扰过滤（±10 bin, ±5 帧邻域均值）+ 竞争抑制（±30 bin, ±8 帧内无严格更大值）
    let mut peaks: Vec<AfpPeak> = Vec::new();
    for (b, t, v) in cands {
        let b0 = b.saturating_sub(10);
        let b1 = (b + 10).min(NUM_BINS - 1);
        let t0 = t.saturating_sub(5);
        let t1 = (t + 5).min(num_frames - 1);
        let mut nb_sum = 0.0f64;
        let mut nb_cnt = 0usize;
        for nb in b0..=b1 {
            let row = nb * num_frames;
            for nt in t0..=t1 {
                nb_sum += mat[row + nt] as f64;
                nb_cnt += 1;
            }
        }
        let nb_mean = (nb_sum / (nb_cnt.max(1) as f64)) as f32;
        if !(nb_mean > 2.0 || (v - nb_mean) > 1.0) {
            continue;
        }

        let rb0 = b.saturating_sub(30);
        let rb1 = (b + 30).min(NUM_BINS - 1);
        let rt0 = t.saturating_sub(8);
        let rt1 = (t + 8).min(num_frames - 1);
        let mut suppressed = false;
        'rival: for nb in rb0..=rb1 {
            let row = nb * num_frames;
            for nt in rt0..=rt1 {
                if mat[row + nt] > v {
                    suppressed = true;
                    break 'rival;
                }
            }
        }
        if !suppressed {
            peaks.push(AfpPeak {
                bin: (b + BIN_START) as i32,
                frame: t as i32,
                level: v,
            });
        }
    }

    if peaks.len() < 4 {
        return Err(crate::i18n::pick(
            "未检测到足够的音乐特征（声音可能过小或为静音）",
            "Not enough musical features detected (audio may be silent or too quiet)",
        )
        .into());
    }

    peaks.sort_by_key(|p| (p.frame, p.bin));

    // 二进制序列化
    let duration_f32 = (pcm_8k.len() as f32) / (AFP_SAMPLE_RATE as f32);
    let mut plain = Vec::with_capacity(80 + peaks.len() * 12);
    plain.extend_from_slice(&(VERSION_STR.len() as u32).to_le_bytes());
    plain.extend_from_slice(VERSION_STR);
    plain.extend_from_slice(&0u32.to_le_bytes());
    plain.extend_from_slice(&0.0f32.to_le_bytes());
    plain.extend_from_slice(&duration_f32.to_le_bytes()); // header offset 35
    plain.extend_from_slice(b"FPVER");
    plain.extend_from_slice(&(VERSION_STR.len() as u32).to_le_bytes());
    plain.extend_from_slice(VERSION_STR);
    plain.extend_from_slice(b"Peak");
    plain.extend_from_slice(&(peaks.len() as u32).to_le_bytes());
    for p in &peaks {
        plain.extend_from_slice(&p.bin.to_le_bytes());
        plain.extend_from_slice(&p.frame.to_le_bytes());
        plain.extend_from_slice(&p.level.to_le_bytes());
    }

    // zlib level 6 压缩
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&plain)
        .map_err(|e| format!("zlib write failed: {e}"))?;
    let mut compressed = encoder
        .finish()
        .map_err(|e| format!("zlib finish failed: {e}"))?;

    // PKCS#7 填充 + AES-128-ECB 加密
    let pad = 16 - (compressed.len() % 16);
    compressed.extend(std::iter::repeat_n(pad as u8, pad));
    let cipher = Aes128::new(GenericArray::from_slice(AES_KEY));
    for chunk in compressed.chunks_exact_mut(16) {
        cipher.encrypt_block(GenericArray::from_mut_slice(chunk));
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&compressed);
    Ok((b64, bucket_sec, peaks.len()))
}

fn rand_uuid_v4_lower() -> String {
    use rand::RngCore;
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0F) | 0x40;
    b[8] = (b[8] & 0x3F) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

fn form_encode(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

/// 将 16kHz 单声道 PCM 发送至网易云原生识曲接口进行识别
pub fn recognize_pcm_16k(samples_16k: &[i16]) -> Result<Option<NeteaseAfpHit>, String> {
    let (fp_b64, bucket_sec, peak_count) = build_fingerprint(samples_16k)?;
    let sid = rand_uuid_v4_lower();
    let body = format!(
        "sessionId={}&algorithmCode=shazam_v2&duration={}&rawdata={}&times=2&decrypt=1",
        form_encode(&sid),
        bucket_sec,
        form_encode(&fp_b64)
    );

    let resp = crate::net::shared_agent()
        .post(MATCH_URL)
        .set("Accept", "*/*")
        .set("Accept-Language", "zh-CN,zh-TW;q=0.9,zh;q=0.8")
        .set("Cache-Control", "no-cache")
        .set(
            "Content-Type",
            "application/x-www-form-urlencoded; charset=UTF-8",
        )
        .set("Pragma", "no-cache")
        .set(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .timeout(Duration::from_secs(10))
        .send_string(&body)
        .map_err(|e| {
            let msg = crate::net::sanitize_err(&e);
            crate::i18n::pick(
                format!("网易云识曲请求失败：{msg}"),
                format!("NetEase recognition request failed: {msg}"),
            )
        })?;

    let text = resp.into_string().map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        crate::i18n::pick(
            format!("网易云识曲响应解析失败：{e}"),
            format!("Failed to parse NetEase recognition response: {e}"),
        )
    })?;
    if v["code"].as_i64() != Some(200) {
        return Err(crate::i18n::pick(
            format!(
                "网易云识曲返回异常 code {}",
                v["code"].as_i64().unwrap_or(-1)
            ),
            format!(
                "NetEase recognition returned code {}",
                v["code"].as_i64().unwrap_or(-1)
            ),
        ));
    }

    let results = v["data"]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if results.is_empty() {
        eprintln!(
            "[recognize] netease afp no match (peaks={peak_count}, bucket={bucket_sec}s)"
        );
        return Ok(None);
    }

    let song = &results[0]["song"];
    let title = song["name"].as_str().unwrap_or("").trim().to_string();
    if title.is_empty() {
        return Ok(None);
    }

    let artists: Vec<String> = song["artists"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a["name"].as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let artist = artists.join(" / ");

    let album_name = song["album"]["name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let raw_cover = song["album"]["picUrl"]
        .as_str()
        .or_else(|| song["album"]["blurPicUrl"].as_str())
        .unwrap_or("")
        .trim();
    let cover = if let Some(rest) = raw_cover.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        raw_cover.to_string()
    };

    let song_id = song["id"].as_i64().unwrap_or(0);
    let duration_ms = song["duration"].as_i64().unwrap_or(0);
    let fee = song["fee"].as_i64().unwrap_or(0);

    let netease_song = if song_id > 0 {
        Some(NetSong {
            id: song_id,
            name: title.clone(),
            ar: if artists.is_empty() {
                vec![NetArtist {
                    name: String::new(),
                }]
            } else {
                artists.into_iter().map(|name| NetArtist { name }).collect()
            },
            ar_legacy: Vec::new(),
            al: NetAlbum {
                name: album_name.clone(),
                pic_url: (!cover.is_empty()).then(|| cover.clone()),
            },
            al_legacy: serde_json::Value::Null,
            dt: duration_ms,
            dt_legacy: 0,
            fee,
        })
    } else {
        None
    };

    Ok(Some(NeteaseAfpHit {
        meta: RecognizedMeta {
            title,
            artist,
            album: album_name,
            cover,
        },
        netease_song,
    }))
}
