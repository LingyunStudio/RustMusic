//! 补读被 UTF-8 解析器跳过的字段。只沿容器目录定位标签，不搜索音频数据。
//! 长度均受父块边界和单字段上限约束，损坏的标签不影响主解析结果。

use super::{corrections, FileType, Fixes};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

const MAX_TEXT: usize = 64 * 1024;
const MAX_ENTRIES: usize = 8192;

fn bytes<const N: usize>(r: &mut impl Read) -> io::Result<[u8; N]> {
    let mut buf = [0; N];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

#[derive(Default)]
struct Text {
    valid: Fixes,
    legacy: Fixes,
}

impl Text {
    fn save(&mut self, index: usize, data: &[u8]) {
        let data = data
            .split(|&b| b == 0)
            .next()
            .unwrap_or_default()
            .trim_ascii();
        if data.is_empty() || data.len() > MAX_TEXT {
            return;
        }
        if let Ok(value) = std::str::from_utf8(data) {
            self.valid[index].get_or_insert_with(|| value.to_owned());
        } else {
            // 与 ID3 的逐字节 Latin-1 映射共用同一套 GB18030 判定。
            self.legacy[index]
                .get_or_insert_with(|| data.iter().copied().map(char::from).collect());
        }
    }

    fn read_value(&mut self, r: &mut impl Read, index: usize, len: u64) -> io::Result<()> {
        if len <= MAX_TEXT as u64 {
            let mut data = vec![0; len as usize];
            r.read_exact(&mut data)?;
            self.save(index, &data);
        }
        Ok(())
    }
}

pub(super) fn read<R: Read + Seek>(r: &mut BufReader<R>, kind: FileType, path: &Path) -> Fixes {
    let mut text = Text::default();
    let result = match kind {
        FileType::Flac => flac(r, &mut text),
        FileType::Vorbis | FileType::Opus => ogg(r, &mut text),
        FileType::Wav => wav(r, &mut text),
        FileType::Mp4 => r.seek(SeekFrom::End(0)).and_then(|end| {
            let mut budget = MAX_ENTRIES;
            mp4(r, 0, end, *b"root", &mut budget, &mut text)
        }),
        _ => return Default::default(),
    };
    if result.is_err() {
        return Default::default();
    }
    let mut fixed = corrections(text.legacy.each_ref().map(Option::as_deref), path);
    for (result, valid) in fixed.iter_mut().zip(text.valid) {
        if valid.is_some() {
            *result = valid;
        }
    }
    fixed
}

// 小块通常已经在 BufReader 缓冲区内，避免每读取一个字段就清空缓存、重读一次。
fn position<R: Read + Seek>(r: &mut BufReader<R>, pos: u64) -> io::Result<()> {
    let current = r.stream_position()?;
    if pos != current {
        r.seek_relative(pos as i64 - current as i64)?;
    }
    Ok(())
}

// RIFF/WAVE 的 LIST/INFO 子块按偶数字节对齐，data 块可能长达数 GB。
fn wav<R: Read + Seek>(r: &mut BufReader<R>, text: &mut Text) -> io::Result<()> {
    let end = r.seek(SeekFrom::End(0))?;
    r.rewind()?;
    let head = bytes::<12>(r)?;
    if &head[..4] != b"RIFF" || &head[8..] != b"WAVE" {
        return Ok(());
    }
    let declared = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
    let end = end.min(8 + u64::from(declared));
    let mut pos = 12;
    let mut info_end = 0;
    for _ in 0..MAX_ENTRIES {
        let limit = if pos < info_end { info_end } else { end };
        if pos + 8 > limit {
            break;
        }
        position(r, pos)?;
        let key = bytes::<4>(r)?;
        let len = u64::from(u32::from_le_bytes(bytes(r)?));
        pos += 8;
        if len > limit - pos {
            break;
        }
        if pos <= info_end {
            if let Some(i) = [*b"INAM", *b"IART", *b"IPRD"]
                .iter()
                .position(|k| *k == key)
            {
                text.read_value(r, i, len)?;
            }
        } else if key == *b"LIST" && len >= 4 && bytes::<4>(r)? == *b"INFO" {
            info_end = pos + len;
            pos += 4;
            continue;
        }
        pos += len + len % 2;
    }
    Ok(())
}

// FLAC 与 Ogg 共用 Vorbis Comment。跳过 vendor 及大字段（例如封面）。
fn comments(r: &mut (impl Read + Seek), end: u64, text: &mut Text) -> io::Result<()> {
    let vendor_len = u32::from_le_bytes(bytes(r)?);
    let mut pos = r.stream_position()? + u64::from(vendor_len);
    if pos + 4 > end {
        return Ok(());
    }
    r.seek(SeekFrom::Start(pos))?;
    let count = u32::from_le_bytes(bytes(r)?) as usize;
    pos += 4;
    let mut buf = Vec::new();
    for _ in 0..count.min(MAX_ENTRIES) {
        if pos + 4 > end {
            break;
        }
        let len = u32::from_le_bytes(bytes(r)?) as usize;
        pos += 4 + len as u64;
        if pos > end {
            break;
        }
        if len > MAX_TEXT {
            r.seek(SeekFrom::Start(pos))?;
            continue;
        }
        buf.resize(len, 0);
        r.read_exact(&mut buf)?;
        let Some(eq) = buf.iter().position(|&b| b == b'=') else {
            continue;
        };
        let i = match buf[..eq].to_ascii_uppercase().as_slice() {
            b"TITLE" => 0,
            b"ARTIST" => 1,
            b"ALBUM" => 2,
            b"ALBUMARTIST" | b"ALBUM ARTIST" => 3,
            _ => continue,
        };
        text.save(i, &buf[eq + 1..]);
    }
    Ok(())
}

fn flac(r: &mut (impl Read + Seek), text: &mut Text) -> io::Result<()> {
    r.rewind()?;
    let mut magic = bytes::<4>(r)?;
    if &magic[..3] == b"ID3" {
        let header = bytes::<6>(r)?;
        let size = header[2..]
            .iter()
            .fold(0u64, |n, b| (n << 7) | u64::from(b & 0x7f));
        let footer = if header[1] & 0x10 != 0 { 10 } else { 0 };
        r.seek(SeekFrom::Start(10 + size + footer))?;
        magic = bytes(r)?;
    }
    if magic != *b"fLaC" {
        return Ok(());
    }
    for _ in 0..MAX_ENTRIES {
        let [kind, a, b, c] = bytes(r)?;
        let len = u32::from_be_bytes([0, a, b, c]);
        if kind & 0x7f == 4 && len >= 8 {
            let end = r.stream_position()? + u64::from(len);
            return comments(r, end, text);
        }
        if kind & 0x80 != 0 {
            break;
        }
        r.seek(SeekFrom::Current(i64::from(len)))?;
    }
    Ok(())
}

// 第二个逻辑包是注释，可能跨页。一旦到达包尾即停止，避免读入后面的音频。
fn ogg(r: &mut (impl Read + Seek), text: &mut Text) -> io::Result<()> {
    r.rewind()?;
    let mut packet = Vec::new();
    let mut first = true;
    let mut serial = None;
    for _ in 0..512 {
        let page = bytes::<27>(r)?;
        let stream = [page[14], page[15], page[16], page[17]];
        if &page[..5] != b"OggS\0" || *serial.get_or_insert(stream) != stream {
            break;
        }
        let mut segments = [0; 255];
        let sizes = &mut segments[..usize::from(page[26])];
        r.read_exact(sizes)?;
        for &len in sizes.iter() {
            let start = packet.len();
            if start + usize::from(len) > 16 * 1024 * 1024 {
                return Ok(());
            }
            packet.resize(start + usize::from(len), 0);
            r.read_exact(&mut packet[start..])?;
            if len == 255 {
                continue;
            }
            if first {
                first = false;
                packet.clear();
                continue;
            }
            if let Some(data) = packet
                .strip_prefix(b"\x03vorbis")
                .or_else(|| packet.strip_prefix(b"OpusTags"))
            {
                return comments(&mut io::Cursor::new(data), data.len() as u64, text);
            }
            return Ok(());
        }
    }
    Ok(())
}

// 只沿 moov/[udta/]meta/ilst/{字段}/data 下降，深度固定。支持 64 位 box
// 以及位于 mdat 之后的 moov，不假设标签都在文件头。
fn mp4<R: Read + Seek>(
    r: &mut BufReader<R>,
    mut pos: u64,
    end: u64,
    parent: [u8; 4],
    budget: &mut usize,
    text: &mut Text,
) -> io::Result<()> {
    const KEYS: [[u8; 4]; 4] = [*b"\xa9nam", *b"\xa9ART", *b"\xa9alb", *b"aART"];
    while end.saturating_sub(pos) >= 8 && *budget > 0 {
        *budget -= 1;
        position(r, pos)?;
        let size = u32::from_be_bytes(bytes(r)?);
        let key = bytes::<4>(r)?;
        let len = match size {
            0 => end - pos,
            1 if end - pos >= 16 => u64::from_be_bytes(bytes(r)?),
            n => u64::from(n),
        };
        let header = if size == 1 { 16 } else { 8 };
        if len < header || len > end - pos {
            break;
        }
        let body = pos + header;
        pos += len;
        match (&parent, &key) {
            (b"root", b"moov") | (b"moov", b"udta") | (b"meta", b"ilst") => {
                mp4(r, body, pos, key, budget, text)?
            }
            (b"moov" | b"udta", b"meta") if pos - body >= 4 => {
                mp4(r, body + 4, pos, key, budget, text)?
            }
            (b"ilst", _) if KEYS.contains(&key) => mp4(r, body, pos, key, budget, text)?,
            (_, b"data") if pos - body >= 8 => {
                if let Some(i) = KEYS.iter().position(|k| *k == parent) {
                    let format = u32::from_be_bytes(bytes(r)?);
                    let _locale = bytes::<4>(r)?;
                    if matches!(format, 0 | 1) {
                        text.read_value(r, i, pos - body - 8)?;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}
