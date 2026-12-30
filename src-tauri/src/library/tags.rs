//! 本地音频标签。保留原始 Tag 供核对，编码修复仅用于显示和曲库，不写回文件。

mod cache;
mod raw;
pub(super) use cache::repair_cache;

use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use lofty::config::ParseOptions;
use lofty::file::{FileType, TaggedFile};
use lofty::id3::v1::Id3v1Tag;
use lofty::id3::v2::{Frame, FrameId, Id3v2Tag};
use lofty::mpeg::MpegFile;
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{Tag, TagType};
use lofty::TextEncoding;

type Fields = [String; 4];
type Fixes = [Option<String>; 4];

// 顺序与曲库的 title / artist / album / album_artist 一致。沿用主标签优先级，
// 不用旧的 ID3v1 覆盖 ID3v2，也不猜测显式声明为 Unicode 的帧。
fn legacy_fields<'a>(v2: Option<&'a Id3v2Tag>, v1: Option<&'a Id3v1Tag>) -> [Option<&'a str>; 4] {
    if let Some(tag) = v2 {
        return ["TIT2", "TPE1", "TALB", "TPE2"].map(|id| {
            match tag.get(&FrameId::Valid(id.into()))? {
                Frame::Text(frame) if frame.encoding == TextEncoding::Latin1 => {
                    // 通用 Tag 的 get_string / Accessor 只读取多值帧中的第一项。
                    frame.value.split('\0').next()
                }
                _ => None,
            }
        });
    }
    if let Some(tag) = v1 {
        return [
            tag.title.as_deref(),
            tag.artist.as_deref(),
            tag.album.as_deref(),
            None,
        ];
    }
    [None; 4]
}

fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{20000}'..='\u{323af}')
}

enum Decoded {
    Utf8(String),
    Gb18030(String),
    AmbiguousSingle(String),
}

/// lofty 对这两类标签按字节映射到 U+0000..U+00FF，可以无损还原原始字节。
/// GB18030 也能把 é、ö 等西文重音和后面的 ASCII 字母拼成汉字，解码成功本身
/// 不能作为纠错依据。要求连续的高位字节或控制码，并用文件名佐证短标题。
fn decode(text: &str, stem: &str) -> Option<Decoded> {
    if text.is_ascii() || text.chars().any(|c| c > '\u{ff}') {
        return None;
    }
    let bytes: Vec<_> = text.chars().map(|c| c as u8).collect();
    if let Ok(utf8) = std::str::from_utf8(&bytes) {
        if utf8.chars().any(is_han) {
            return Some(Decoded::Utf8(utf8.to_owned()));
        }
    }

    // 文件名已印证原有西文拼写时，保留它（即便有连续几个重音字母）。
    if text.trim().chars().all(char::is_alphabetic) && stem.contains(text.trim()) {
        return None;
    }
    let decoded =
        encoding_rs::GB18030.decode_without_bom_handling_and_without_replacement(&bytes)?;
    let han = decoded.chars().filter(|&c| is_han(c)).count();
    if han == 0
        || decoded
            .chars()
            .any(|c| matches!(c, '\u{e000}'..='\u{f8ff}'))
    {
        return None;
    }
    let dense = bytes.windows(4).any(|w| w.iter().all(|b| !b.is_ascii()));
    let controls = bytes.iter().any(|&b| (0x80..=0x9f).contains(&b));
    if (han >= 2 && (dense || controls)) || stem.contains(decoded.trim()) {
        return Some(Decoded::Gb18030(decoded.into_owned()));
    }
    // 两个高位字节也可能是西文。只有同一份标签里有其他明确的 GB 字段才采纳。
    if bytes.trim_ascii().len() == 2 && bytes.trim_ascii().iter().all(|b| !b.is_ascii()) {
        return Some(Decoded::AmbiguousSingle(decoded.into_owned()));
    }
    None
}

fn corrections(fields: [Option<&str>; 4], path: &Path) -> Fixes {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let decoded = fields.map(|field| decode(field?, stem));
    let has_gb = decoded
        .iter()
        .any(|s| matches!(s, Some(Decoded::Gb18030(_))));
    decoded.map(|s| match s? {
        Decoded::Utf8(text) | Decoded::Gb18030(text) => Some(text),
        Decoded::AmbiguousSingle(text) => has_gb.then_some(text),
    })
}

// .oga 没有默认解析器，.ogg 既可能是 Vorbis，也可能是 Opus。
// 仅对 Ogg 容器按内容探测，避免把带 ID3 前缀的 AAC 或 FLAC 当成 MP3。
pub(super) fn open(path: &Path) -> lofty::error::Result<Probe<BufReader<File>>> {
    let probe = Probe::open(path)?;
    if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ogg") || ext.eq_ignore_ascii_case("oga"))
    {
        return Ok(probe.guess_file_type()?);
    }
    Ok(probe)
}

pub(crate) fn read_from_path(path: impl AsRef<Path>) -> lofty::error::Result<TaggedFile> {
    open(path.as_ref())?.read()
}

fn fields(tag: Option<&Tag>) -> Fields {
    [
        ItemKey::TrackTitle,
        ItemKey::TrackArtist,
        ItemKey::AlbumTitle,
        ItemKey::AlbumArtist,
    ]
    .map(|key| {
        tag.and_then(|t| t.get_string(&key))
            .unwrap_or_default()
            .to_owned()
    })
}

pub(super) struct Metadata {
    pub file: TaggedFile,
    pub text: Fields,
}

pub(super) fn read(path: &Path, options: ParseOptions) -> lofty::error::Result<Metadata> {
    let probe = open(path)?;
    let kind = probe
        .file_type()
        .ok_or_else(|| lofty::error::LoftyError::new(lofty::error::ErrorKind::UnknownFormat))?;
    let mut reader = probe.into_inner();
    // 转成通用 Tag 后会丢掉 ID3 每个帧的编码，先在原始标签上识别。
    let mut id3: Fixes = Default::default();
    let file: TaggedFile = match kind {
        FileType::Mpeg => {
            let f = MpegFile::read_from(&mut reader, options)?;
            id3 = corrections(legacy_fields(f.id3v2(), f.id3v1()), path);
            f.into()
        }
        FileType::Aac => {
            let f = lofty::aac::AacFile::read_from(&mut reader, options)?;
            id3 = corrections(legacy_fields(f.id3v2(), f.id3v1()), path);
            f.into()
        }
        FileType::Wav => {
            let f = lofty::iff::wav::WavFile::read_from(&mut reader, options)?;
            id3 = corrections(legacy_fields(f.id3v2(), None), path);
            f.into()
        }
        FileType::Flac => {
            let f = lofty::flac::FlacFile::read_from(&mut reader, options)?;
            id3 = corrections(legacy_fields(f.id3v2(), None), path);
            f.into()
        }
        _ => Probe::with_file_type(&mut reader, kind)
            .options(options)
            .read()?,
    };

    let primary = file.primary_tag().or_else(|| file.first_tag());
    let mut text = fields(primary);
    let selected_id3 =
        primary.is_some_and(|t| matches!(t.tag_type(), TagType::Id3v1 | TagType::Id3v2));
    if selected_id3 {
        for (field, fixed) in text.iter_mut().zip(&mut id3) {
            if let Some(value) = fixed.take() {
                *field = value;
            }
        }
    }

    // 宽松模式会跳过无法按 UTF-8 读取的字段。仅在有缺项时补读原始标签，
    // 不覆盖已经正确解码的文本，也不把修复结果混入今后用于写盘的 Tag。
    // RIFF INFO 没有专辑艺术家字段，缺这一项不必再遍历 WAV。
    let native = if kind == FileType::Wav {
        &text[..3]
    } else {
        &text[..]
    };
    if native.iter().any(String::is_empty) {
        let extra = raw::read(&mut reader, kind, path);
        for (field, value) in text.iter_mut().zip(extra) {
            if field.is_empty() {
                *field = value.unwrap_or_default();
            }
        }
    }
    // 旧 FLAC 可能只有 ID3 存有曲目信息，Vorbis Comment 只含编码器或封面。
    if kind == FileType::Flac && !selected_id3 {
        if let Some(tag) = file.tag(TagType::Id3v2) {
            let fallback = fields(Some(tag));
            for (i, value) in fallback.into_iter().enumerate() {
                if text[i].is_empty() {
                    text[i] = id3[i].take().unwrap_or(value);
                }
            }
        }
    }
    Ok(Metadata { file, text })
}

#[cfg(test)]
mod tests;
