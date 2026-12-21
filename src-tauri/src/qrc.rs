//! QQ Music QRC lyrics: a Triple-DES encrypted, zlib compressed XML payload.
//!
//! The DES variant used by QQ Music is non-standard (custom permutation order).
//! Once decrypted, the XML carries a `LyricContent` string whose timed lines
//! look like:
//!   `[lineStart,lineDuration]word(wordStart,wordDuration)word(...)...`
//! where every timestamp is in absolute milliseconds and the timing tuple comes
//! after the word it belongs to.

// Copyright (c) J0R6IT0 (original author)
// SPDX-License-Identifier: MIT
//
// This file is originally from:
// https://github.com/J0R6IT0/navidrome-lyrics-plugin/blob/4b78b89bd53ddf78dfb15769379347a37cd23e92/src/providers/qqmusic/qrc.rs
//
// Modifications made under Apache-2.0 (see project LICENSE):
// - `to_enhanced_lrc`: completely reimplemented to use custom formatting with `<timestamp>` tags
//   around each word and an explicit end tag after the last word, instead of relying on the `elrc` module.
// - `to_lrc`: unchanged in logic but now uses the internal `format_timestamp` function.
// - Added helper function `format_timestamp` to format milliseconds as `mm:ss.xx`.
// All other code and comments remain unchanged from the original.
//
// The original MIT license notice applies to the unmodified portions.

use flate2::read::ZlibDecoder;
use regex::Regex;
use std::io::Read;

/// 24-byte key, split into three 8-byte DES keys.
const QRC_KEY: &[u8; 24] = b"!@#)(*$%123ZXC!@!@#)(NHL";

const ENCRYPT: u8 = 1;
const DECRYPT: u8 = 0;

type RoundKey = [u8; 6];
type DesSchedule = [RoundKey; 16];
type TripleSchedule = [DesSchedule; 3];

#[rustfmt::skip]
const SBOX: [[u8; 64]; 8] = [
    [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
     0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
     4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
     15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
    [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
     3, 13, 4, 7, 15, 2, 8, 15, 12, 0, 1, 10, 6, 9, 11, 5,
     0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
     13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
    [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
     13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
     13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
     1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
    [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
     13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
     10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
     3, 15, 0, 6, 10, 10, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
    [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
     14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
     4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
     11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
    [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
     10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
     9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
     4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
    [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
     13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
     1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
     6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
    [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
     1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
     7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
     2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];

/// Decrypts a hex-encoded QRC payload and returns the inner XML string.
pub fn decrypt(hex: &str) -> Result<String, String> {
    let bytes = hex_decode(hex)?;
    if bytes.is_empty() || !bytes.len().is_multiple_of(8) {
        return Err("qrc payload length is not a multiple of 8".to_string());
    }

    let schedule = triple_des_key_setup(QRC_KEY, DECRYPT);

    let mut data = Vec::with_capacity(bytes.len());
    for block in bytes.chunks_exact(8) {
        let mut input = [0u8; 8];
        input.copy_from_slice(block);
        data.extend_from_slice(&triple_des_crypt(&input, &schedule));
    }

    let mut decoder = ZlibDecoder::new(&data[..]).take(4 * 1024 * 1024);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|e| format!("qrc inflate failed: {e}"))?;

    String::from_utf8(out).map_err(|e| format!("qrc is not valid UTF-8: {e}"))
}

struct QrcLine {
    start_ms: u64,
    words: Vec<Word>,
}

struct Word {
    text: String,
    start_ms: u64,
    duration_ms: u64,
}

/// Convert QRC content to Enhanced LRC format.
/// 每字同时写起止标签 `<start>text<end>`（与 yrc/krc 一致），避免句中停顿时
/// 逐字染色把空白拍拉长到下一字开始。
/// 若 QRC 正文带有非零 `[offset:...]`, 一并透传到增强 LRC 头部，确保与官方翻译 LRC 的时间偏移一致。
pub fn to_enhanced_lrc(content: &str) -> String {
    let mut out = Vec::new();
    if let Some(offset_ms) = extract_offset_ms(content).filter(|&v| v != 0) {
        out.push(format!("[offset:{offset_ms}]"));
    }

    for line in parse_lines(content) {
        let mut rendered = format!("[{}]", format_timestamp(line.start_ms as i64));
        for word in &line.words {
            let end_ms = word.start_ms.saturating_add(word.duration_ms);
            rendered.push_str(&format!(
                "<{}>{}<{}>",
                format_timestamp(word.start_ms as i64),
                word.text,
                format_timestamp(end_ms as i64)
            ));
        }
        out.push(rendered);
    }

    out.join("\n")
}

fn extract_offset_ms(content: &str) -> Option<i64> {
    for raw in content.lines() {
        let trimmed = raw.trim().trim_start_matches('\u{feff}');
        if let Some(rest) = trimmed.strip_prefix("[offset:") {
            if let Some(end) = rest.find(']') {
                if let Ok(v) = rest[..end].trim().parse::<i64>() {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// Convert QRC content to plain LRC format.
#[allow(dead_code)]
pub fn to_lrc(content: &str) -> String {
    let mut out = Vec::new();
    if let Some(offset_ms) = extract_offset_ms(content).filter(|&v| v != 0) {
        out.push(format!("[offset:{offset_ms}]"));
    }

    for line in parse_lines(content) {
        let text: String = line.words.iter().map(|w| w.text.as_str()).collect();
        out.push(format!(
            "[{}]{}",
            format_timestamp(line.start_ms as i64),
            text
        ));
    }

    out.join("\n")
}

/// Convert QRC-style timed lines (`[startMs,durMs]text`) without word tuples into plain LRC.
/// Used when an encrypted `trans` payload uses `[startMs,durMs]` timestamps instead of `[mm:ss.xx]`.
pub fn timed_lines_to_lrc(content: &str) -> String {
    static LINE_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static WORD_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let line_re = LINE_RE.get_or_init(|| Regex::new(r"^\[(\d+),(\d+)\](.*)$").unwrap());
    let word_re = WORD_RE.get_or_init(|| Regex::new(r"\(\d+,\d+\)").unwrap());

    let mut out = Vec::new();
    if let Some(offset_ms) = extract_offset_ms(content).filter(|&v| v != 0) {
        out.push(format!("[offset:{offset_ms}]"));
    }
    for raw in content.lines() {
        let trimmed = raw.trim().trim_start_matches('\u{feff}');
        if let Some(caps) = line_re.captures(trimmed) {
            let start_ms: i64 = caps[1].parse().unwrap_or(0);
            let body = caps.get(3).map_or("", |m| m.as_str());
            let clean = word_re.replace_all(body, "");
            out.push(format!("[{}]{}", format_timestamp(start_ms), clean.trim()));
        }
    }
    out.join("\n")
}

fn parse_lines(content: &str) -> Vec<QrcLine> {
    static LINE_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static WORD_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let line_re = LINE_RE.get_or_init(|| Regex::new(r"^\[(\d+),(\d+)\](.*)$").unwrap());
    let word_re = WORD_RE.get_or_init(|| Regex::new(r"\((\d+),(\d+)\)").unwrap());

    let mut lines = Vec::new();

    for raw in content.lines() {
        let trimmed = raw.trim().trim_start_matches('\u{feff}');
        let Some(caps) = line_re.captures(trimmed) else {
            continue;
        };

        let start_ms: u64 = caps[1].parse().unwrap_or(0);
        let body = caps.get(3).map_or("", |m| m.as_str());

        // QRC 布局（真实数据 55 行统计）与 yrc **相反**：行以首字开头、
        // 以末元组结尾——[行start,行dur]字1(字1起,字1时长)字2(…)…
        // 即元组跟在字**后面**，配它前面的文本段。
        // （yrc/网易云是元组在字前面，见 lyrics.rs::yrc_to_enhanced_lrc；
        //   两者不可套用同一配对方向，否则行首/行末丢字。）
        let mut words = Vec::new();
        let mut cursor = 0;
        for m in word_re.captures_iter(body) {
            let whole = m.get(0).unwrap();
            let text = body[cursor..whole.start()].to_string();
            cursor = whole.end();
            words.push(Word {
                text,
                start_ms: m[1].parse().unwrap_or(0),
                duration_ms: m[2].parse().unwrap_or(0),
            });
        }

        if !words.is_empty() {
            lines.push(QrcLine { start_ms, words });
        }
    }

    lines
}

/// Extract the `LyricContent` attribute value from the decrypted XML (with XML entity unescaping).
/// QQ QRC XML 常在歌词正文里直接夹带未转义的双引号 `"`（如 `I said "Don't mind..."`），
/// 不能用 `[^"]*` 匹配，必须匹配到 XML 标签闭合 `"/>` 或下一属性边界。
pub fn extract_lyric_content(xml: &str) -> Option<String> {
    static RE_CLOSE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static RE_ATTR: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re_close = RE_CLOSE.get_or_init(|| Regex::new(r#"LyricContent="([\s\S]*?)"\s*/>"#).unwrap());
    let re_attr = RE_ATTR.get_or_init(|| {
        Regex::new(r#"LyricContent="([\s\S]*?)"(?:\s*>|\s+[A-Za-z_][\w-]*=")"#).unwrap()
    });
    let caps = re_close.captures(xml).or_else(|| re_attr.captures(xml))?;
    let raw = &caps[1];
    let unescaped = raw
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    (!unescaped.trim().is_empty()).then_some(unescaped)
}

/// Check if the content is in QRC format (lines start with `[number,number]`).
pub fn is_qrc(content: &str) -> bool {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?m)^\[\d+,\d+\]").unwrap());
    re.is_match(content)
}

fn hex_decode(hex: &str) -> Result<Vec<u8>, String> {
    let hex = hex.trim().as_bytes();
    if !hex.len().is_multiple_of(2) {
        return Err("qrc payload is not valid hex (odd length)".to_string());
    }

    hex.chunks_exact(2)
        .map(|pair| {
            let hi = (pair[0] as char).to_digit(16);
            let lo = (pair[1] as char).to_digit(16);
            match (hi, lo) {
                (Some(hi), Some(lo)) => Ok((hi * 16 + lo) as u8),
                _ => Err("qrc payload is not valid hex".to_string()),
            }
        })
        .collect()
}

fn bitnum(a: &[u8; 8], b: usize, c: u32) -> u32 {
    (((a[(b / 32) * 4 + 3 - (b % 32) / 8] >> (7 - b % 8)) & 1) as u32) << c
}

fn bitnum_intr(a: u32, b: u32, c: u32) -> u32 {
    ((a >> (31 - b)) & 1) << c
}

fn bitnum_intl(a: u32, b: u32, c: u32) -> u32 {
    (a.wrapping_shl(b) & 0x8000_0000) >> c
}

fn sbox_bit(a: u32) -> usize {
    ((a & 32) | ((a & 31) >> 1) | ((a & 1) << 4)) as usize
}

fn initial_permutation(input: &[u8; 8]) -> (u32, u32) {
    let s0 = bitnum(input, 57, 31)
        | bitnum(input, 49, 30)
        | bitnum(input, 41, 29)
        | bitnum(input, 33, 28)
        | bitnum(input, 25, 27)
        | bitnum(input, 17, 26)
        | bitnum(input, 9, 25)
        | bitnum(input, 1, 24)
        | bitnum(input, 59, 23)
        | bitnum(input, 51, 22)
        | bitnum(input, 43, 21)
        | bitnum(input, 35, 20)
        | bitnum(input, 27, 19)
        | bitnum(input, 19, 18)
        | bitnum(input, 11, 17)
        | bitnum(input, 3, 16)
        | bitnum(input, 61, 15)
        | bitnum(input, 53, 14)
        | bitnum(input, 45, 13)
        | bitnum(input, 37, 12)
        | bitnum(input, 29, 11)
        | bitnum(input, 21, 10)
        | bitnum(input, 13, 9)
        | bitnum(input, 5, 8)
        | bitnum(input, 63, 7)
        | bitnum(input, 55, 6)
        | bitnum(input, 47, 5)
        | bitnum(input, 39, 4)
        | bitnum(input, 31, 3)
        | bitnum(input, 23, 2)
        | bitnum(input, 15, 1)
        | bitnum(input, 7, 0);

    let s1 = bitnum(input, 56, 31)
        | bitnum(input, 48, 30)
        | bitnum(input, 40, 29)
        | bitnum(input, 32, 28)
        | bitnum(input, 24, 27)
        | bitnum(input, 16, 26)
        | bitnum(input, 8, 25)
        | bitnum(input, 0, 24)
        | bitnum(input, 58, 23)
        | bitnum(input, 50, 22)
        | bitnum(input, 42, 21)
        | bitnum(input, 34, 20)
        | bitnum(input, 26, 19)
        | bitnum(input, 18, 18)
        | bitnum(input, 10, 17)
        | bitnum(input, 2, 16)
        | bitnum(input, 60, 15)
        | bitnum(input, 52, 14)
        | bitnum(input, 44, 13)
        | bitnum(input, 36, 12)
        | bitnum(input, 28, 11)
        | bitnum(input, 20, 10)
        | bitnum(input, 12, 9)
        | bitnum(input, 4, 8)
        | bitnum(input, 62, 7)
        | bitnum(input, 54, 6)
        | bitnum(input, 46, 5)
        | bitnum(input, 38, 4)
        | bitnum(input, 30, 3)
        | bitnum(input, 22, 2)
        | bitnum(input, 14, 1)
        | bitnum(input, 6, 0);

    (s0, s1)
}

fn inverse_permutation(s0: u32, s1: u32) -> [u8; 8] {
    let mut d = [0u8; 8];
    d[3] = (bitnum_intr(s1, 7, 7)
        | bitnum_intr(s0, 7, 6)
        | bitnum_intr(s1, 15, 5)
        | bitnum_intr(s0, 15, 4)
        | bitnum_intr(s1, 23, 3)
        | bitnum_intr(s0, 23, 2)
        | bitnum_intr(s1, 31, 1)
        | bitnum_intr(s0, 31, 0)) as u8;
    d[2] = (bitnum_intr(s1, 6, 7)
        | bitnum_intr(s0, 6, 6)
        | bitnum_intr(s1, 14, 5)
        | bitnum_intr(s0, 14, 4)
        | bitnum_intr(s1, 22, 3)
        | bitnum_intr(s0, 22, 2)
        | bitnum_intr(s1, 30, 1)
        | bitnum_intr(s0, 30, 0)) as u8;
    d[1] = (bitnum_intr(s1, 5, 7)
        | bitnum_intr(s0, 5, 6)
        | bitnum_intr(s1, 13, 5)
        | bitnum_intr(s0, 13, 4)
        | bitnum_intr(s1, 21, 3)
        | bitnum_intr(s0, 21, 2)
        | bitnum_intr(s1, 29, 1)
        | bitnum_intr(s0, 29, 0)) as u8;
    d[0] = (bitnum_intr(s1, 4, 7)
        | bitnum_intr(s0, 4, 6)
        | bitnum_intr(s1, 12, 5)
        | bitnum_intr(s0, 12, 4)
        | bitnum_intr(s1, 20, 3)
        | bitnum_intr(s0, 20, 2)
        | bitnum_intr(s1, 28, 1)
        | bitnum_intr(s0, 28, 0)) as u8;
    d[7] = (bitnum_intr(s1, 3, 7)
        | bitnum_intr(s0, 3, 6)
        | bitnum_intr(s1, 11, 5)
        | bitnum_intr(s0, 11, 4)
        | bitnum_intr(s1, 19, 3)
        | bitnum_intr(s0, 19, 2)
        | bitnum_intr(s1, 27, 1)
        | bitnum_intr(s0, 27, 0)) as u8;
    d[6] = (bitnum_intr(s1, 2, 7)
        | bitnum_intr(s0, 2, 6)
        | bitnum_intr(s1, 10, 5)
        | bitnum_intr(s0, 10, 4)
        | bitnum_intr(s1, 18, 3)
        | bitnum_intr(s0, 18, 2)
        | bitnum_intr(s1, 26, 1)
        | bitnum_intr(s0, 26, 0)) as u8;
    d[5] = (bitnum_intr(s1, 1, 7)
        | bitnum_intr(s0, 1, 6)
        | bitnum_intr(s1, 9, 5)
        | bitnum_intr(s0, 9, 4)
        | bitnum_intr(s1, 17, 3)
        | bitnum_intr(s0, 17, 2)
        | bitnum_intr(s1, 25, 1)
        | bitnum_intr(s0, 25, 0)) as u8;
    d[4] = (bitnum_intr(s1, 0, 7)
        | bitnum_intr(s0, 0, 6)
        | bitnum_intr(s1, 8, 5)
        | bitnum_intr(s0, 8, 4)
        | bitnum_intr(s1, 16, 3)
        | bitnum_intr(s0, 16, 2)
        | bitnum_intr(s1, 24, 1)
        | bitnum_intr(s0, 24, 0)) as u8;
    d
}

fn feistel(state: u32, key: &RoundKey) -> u32 {
    let t1 = bitnum_intl(state, 31, 0)
        | ((state & 0xf000_0000) >> 1)
        | bitnum_intl(state, 4, 5)
        | bitnum_intl(state, 3, 6)
        | ((state & 0x0f00_0000) >> 3)
        | bitnum_intl(state, 8, 11)
        | bitnum_intl(state, 7, 12)
        | ((state & 0x00f0_0000) >> 5)
        | bitnum_intl(state, 12, 17)
        | bitnum_intl(state, 11, 18)
        | ((state & 0x000f_0000) >> 7)
        | bitnum_intl(state, 16, 23);

    let t2 = bitnum_intl(state, 15, 0)
        | ((state & 0x0000_f000) << 15)
        | bitnum_intl(state, 20, 5)
        | bitnum_intl(state, 19, 6)
        | ((state & 0x0000_0f00) << 13)
        | bitnum_intl(state, 24, 11)
        | bitnum_intl(state, 23, 12)
        | ((state & 0x0000_00f0) << 11)
        | bitnum_intl(state, 28, 17)
        | bitnum_intl(state, 27, 18)
        | ((state & 0x0000_000f) << 9)
        | bitnum_intl(state, 0, 23);

    let lrg = [
        ((t1 >> 24) & 0xff) ^ key[0] as u32,
        ((t1 >> 16) & 0xff) ^ key[1] as u32,
        ((t1 >> 8) & 0xff) ^ key[2] as u32,
        ((t2 >> 24) & 0xff) ^ key[3] as u32,
        ((t2 >> 16) & 0xff) ^ key[4] as u32,
        ((t2 >> 8) & 0xff) ^ key[5] as u32,
    ];

    let state = ((SBOX[0][sbox_bit(lrg[0] >> 2)] as u32) << 28)
        | ((SBOX[1][sbox_bit(((lrg[0] & 0x03) << 4) | (lrg[1] >> 4))] as u32) << 24)
        | ((SBOX[2][sbox_bit(((lrg[1] & 0x0f) << 2) | (lrg[2] >> 6))] as u32) << 20)
        | ((SBOX[3][sbox_bit(lrg[2] & 0x3f)] as u32) << 16)
        | ((SBOX[4][sbox_bit(lrg[3] >> 2)] as u32) << 12)
        | ((SBOX[5][sbox_bit(((lrg[3] & 0x03) << 4) | (lrg[4] >> 4))] as u32) << 8)
        | ((SBOX[6][sbox_bit(((lrg[4] & 0x0f) << 2) | (lrg[5] >> 6))] as u32) << 4)
        | (SBOX[7][sbox_bit(lrg[5] & 0x3f)] as u32);

    bitnum_intl(state, 15, 0)
        | bitnum_intl(state, 6, 1)
        | bitnum_intl(state, 19, 2)
        | bitnum_intl(state, 20, 3)
        | bitnum_intl(state, 28, 4)
        | bitnum_intl(state, 11, 5)
        | bitnum_intl(state, 27, 6)
        | bitnum_intl(state, 16, 7)
        | bitnum_intl(state, 0, 8)
        | bitnum_intl(state, 14, 9)
        | bitnum_intl(state, 22, 10)
        | bitnum_intl(state, 25, 11)
        | bitnum_intl(state, 4, 12)
        | bitnum_intl(state, 17, 13)
        | bitnum_intl(state, 30, 14)
        | bitnum_intl(state, 9, 15)
        | bitnum_intl(state, 1, 16)
        | bitnum_intl(state, 7, 17)
        | bitnum_intl(state, 23, 18)
        | bitnum_intl(state, 13, 19)
        | bitnum_intl(state, 31, 20)
        | bitnum_intl(state, 26, 21)
        | bitnum_intl(state, 2, 22)
        | bitnum_intl(state, 8, 23)
        | bitnum_intl(state, 18, 24)
        | bitnum_intl(state, 12, 25)
        | bitnum_intl(state, 29, 26)
        | bitnum_intl(state, 5, 27)
        | bitnum_intl(state, 21, 28)
        | bitnum_intl(state, 10, 29)
        | bitnum_intl(state, 3, 30)
        | bitnum_intl(state, 24, 31)
}

fn crypt(input: &[u8; 8], schedule: &DesSchedule) -> [u8; 8] {
    let (mut s0, mut s1) = initial_permutation(input);

    for round in &schedule[..15] {
        let previous = s1;
        s1 = feistel(s1, round) ^ s0;
        s0 = previous;
    }
    s0 ^= feistel(s1, &schedule[15]);

    inverse_permutation(s0, s1)
}

#[rustfmt::skip]
const KEY_PERM_C: [usize; 28] = [
    56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17,
    9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35,
];
#[rustfmt::skip]
const KEY_PERM_D: [usize; 28] = [
    62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21,
    13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27, 19, 11, 3,
];
#[rustfmt::skip]
const KEY_COMPRESSION: [u32; 48] = [
    13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9, 22, 18, 11, 3,
    25, 7, 15, 6, 26, 19, 12, 1, 40, 51, 30, 36, 46, 54, 29, 39,
    50, 44, 32, 47, 43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31,
];
const KEY_RND_SHIFT: [u32; 16] = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

fn key_schedule(key: &[u8; 8], mode: u8) -> DesSchedule {
    let mut schedule = [[0u8; 6]; 16];

    let mut c: u32 = (0..28)
        .map(|i| bitnum(key, KEY_PERM_C[i], 31 - i as u32))
        .sum();
    let mut d: u32 = (0..28)
        .map(|i| bitnum(key, KEY_PERM_D[i], 31 - i as u32))
        .sum();

    for (i, &shift) in KEY_RND_SHIFT.iter().enumerate() {
        c = (c.wrapping_shl(shift) | (c >> (28 - shift))) & 0xffff_fff0;
        d = (d.wrapping_shl(shift) | (d >> (28 - shift))) & 0xffff_fff0;

        let togen = if mode == DECRYPT { 15 - i } else { i };
        let round = &mut schedule[togen];

        for j in 0..24 {
            round[j / 8] |= bitnum_intr(c, KEY_COMPRESSION[j], 7 - (j as u32 % 8)) as u8;
        }
        for j in 24..48 {
            round[j / 8] |= bitnum_intr(d, KEY_COMPRESSION[j] - 27, 7 - (j as u32 % 8)) as u8;
        }
    }

    schedule
}

fn triple_des_key_setup(key: &[u8; 24], mode: u8) -> TripleSchedule {
    let k0: [u8; 8] = key[0..8].try_into().unwrap();
    let k1: [u8; 8] = key[8..16].try_into().unwrap();
    let k2: [u8; 8] = key[16..24].try_into().unwrap();

    if mode == ENCRYPT {
        [
            key_schedule(&k0, ENCRYPT),
            key_schedule(&k1, DECRYPT),
            key_schedule(&k2, ENCRYPT),
        ]
    } else {
        [
            key_schedule(&k2, DECRYPT),
            key_schedule(&k1, ENCRYPT),
            key_schedule(&k0, DECRYPT),
        ]
    }
}

fn triple_des_crypt(data: &[u8; 8], schedule: &TripleSchedule) -> [u8; 8] {
    let mut block = *data;
    for des in schedule {
        block = crypt(&block, des);
    }
    block
}

/// Format milliseconds to `mm:ss.xx` (hundredths).
fn format_timestamp(ms: i64) -> String {
    let total_secs = ms / 1000;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    let hundredths = (ms % 1000) / 10;
    format!("{:02}:{:02}.{:02}", mins, secs, hundredths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qrc_word_pairing() {
        // 真实 QRC 布局（55 行实测统计，样例取自《茶汤》）：
        // [行start,行dur]字1(字1起,字1时长)字2(…)… —— 元组跟在字**后面**
        //（与 yrc 相反），行以首字开头、以末元组结尾。
        let content = "[0,8540]茶(0,610)汤(610,610) (1220,610)-(1830,610)郁(2440,610)可(3050,610)唯(3660,610)";
        let lines = parse_lines(content);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].start_ms, 0);
        let ws = &lines[0].words;
        assert_eq!(ws.len(), 7);
        assert_eq!(
            (ws[0].text.as_str(), ws[0].start_ms, ws[0].duration_ms),
            ("茶", 0, 610)
        );
        assert_eq!((ws[1].text.as_str(), ws[1].start_ms), ("汤", 610));
        // 元组间的空格/连字符也是词条目（演唱间隙逐字点亮）
        assert_eq!((ws[2].text.as_str(), ws[2].start_ms), (" ", 1220));
        assert_eq!((ws[3].text.as_str(), ws[3].start_ms), ("-", 1830));
        assert_eq!((ws[6].text.as_str(), ws[6].start_ms), ("唯", 3660));
        // 转增强 LRC：行首第一个字（元组前文本段）必须保留并有时间轴
        let enhanced = to_enhanced_lrc(content);
        assert!(
            enhanced.contains("[00:00.00]<00:00.00>茶<00:00.61>"),
            "enhanced: {enhanced}"
        );
        assert!(
            enhanced.contains("<00:03.66>唯<00:04.27>"),
            "enhanced: {enhanced}"
        );
    }

    #[test]
    fn qrc_preserves_nonzero_offset_and_timed_lines_trans() {
        let content = "[offset:-1500]\n[5000,1000]Hi(5000,500)";
        let enhanced = to_enhanced_lrc(content);
        assert!(enhanced.starts_with("[offset:-1500]\n"), "enhanced: {enhanced}");

        let trans_qrc = "[offset:200]\n[5000,1000]你好(5000,500)\n[7000,1000]世界";
        let trans_lrc = timed_lines_to_lrc(trans_qrc);
        assert!(trans_lrc.contains("[offset:200]"));
        assert!(trans_lrc.contains("[00:05.00]你好"));
        assert!(trans_lrc.contains("[00:07.00]世界"));
    }

    #[test]
    fn extract_lyric_content_preserves_unescaped_quotes() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[29560,3750]She(29560,200) was(29760,200)
[33310,5380]I(33310,100) said(33410,200) "Don't mind"(33610,500)
[38690,5110]Who(38690,200) will(38890,200)"/></LyricInfo></QrcInfos>"#;
        let content = extract_lyric_content(xml).expect("extract");
        assert!(content.contains(r#""Don't mind""#), "content: {content}");
        assert!(content.contains("[38690,5110]Who"), "content: {content}");
        let enhanced = to_enhanced_lrc(&content);
        assert_eq!(enhanced.lines().count(), 3, "enhanced: {enhanced}");
    }
}
