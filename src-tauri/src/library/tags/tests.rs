use super::*;
use crate::{db, library};
use parking_lot::Mutex;
use rusqlite::params;
use std::fs;

// 自造 MPEG-1 Layer III 静音帧，避免依赖外部编码器或曲库文件。
fn audio() -> Vec<u8> {
    let mut frame = [0u8; 417]; // 128 kbps, 44.1 kHz，无 padding
    frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x00]);
    frame.repeat(8)
}

fn gb(text: &str) -> Vec<u8> {
    let (bytes, _, errors) = encoding_rs::GB18030.encode(text);
    assert!(!errors);
    bytes.into_owned()
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

fn v1() -> Vec<u8> {
    let mut tag = [0u8; 128];
    tag[..3].copy_from_slice(b"TAG");
    for (slot, text) in tag[3..93].chunks_mut(30).zip(["中文测试", "歌手", "专辑"]) {
        let bytes = gb(text);
        slot[..bytes.len()].copy_from_slice(&bytes);
    }
    let mut data = audio();
    data.extend(tag);
    data
}

fn v2(version: u8, values: &[(&[u8; 4], u8, &[u8])]) -> Vec<u8> {
    let mut data = vec![b'I', b'D', b'3', version, 0, 0, 0, 0, 0, 0];
    for &(id, encoding, bytes) in values {
        data.extend(id);
        data.extend(((bytes.len() + 1) as u32).to_be_bytes());
        data.extend([0, 0, encoding]);
        data.extend(bytes);
    }
    assert!(data.len() - 10 < 128);
    data[9] = (data.len() - 10) as u8;
    data.extend(audio());
    data
}

fn sample(data: &[u8], test: impl FnOnce(&Path)) {
    sample_as("MP3", data, test);
}

fn sample_as(ext: &str, data: &[u8], test: impl FnOnce(&Path)) {
    let path = std::env::temp_dir().join(format!("rustmusic-{}.{ext}", rand::random::<u64>()));
    fs::write(&path, data).unwrap();
    test(&path);
    assert_eq!(fs::read(&path).unwrap(), data);
    fs::remove_file(path).unwrap();
}

#[test]
fn imports_gbk_id3v1_and_mislabeled_v23() {
    for data in [
        v1(),
        v2(
            3,
            &[
                (b"TIT2", 0, &gb("中文测试")),
                (b"TPE1", 0, &gb("歌手")),
                (b"TALB", 0, &gb("专辑")),
            ],
        ),
    ] {
        sample(&data, |path| {
            let t = library::parse_track(path, path.parent().unwrap()).unwrap();
            assert_eq!(t.title, "中文测试");
            assert_eq!(t.artist, "歌手");
            assert_eq!(t.album, "专辑");
            assert!(t.duration > 0.0);
            assert_eq!(t.sample_rate, 44100);
        });
    }
}

#[test]
fn respects_each_frames_encoding_and_prefers_v2() {
    let utf16: Vec<_> = "\u{feff}ÖÐÎÄ"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut data = v2(
        4,
        &[
            (b"TIT2", 3, "ÖÐÎÄ".as_bytes()),
            (b"TPE1", 1, &utf16),
            (b"TALB", 0, "中文测试".as_bytes()),
            (b"TPE2", 0, &gb("群星")),
        ],
    );
    data.extend(&v1()[audio().len()..]);
    sample(&data, |path| {
        let t = library::parse_track(path, path.parent().unwrap()).unwrap();
        assert_eq!(t.title, "ÖÐÎÄ");
        assert_eq!(t.artist, "ÖÐÎÄ");
        assert_eq!(t.album, "中文测试");
        assert_eq!(t.album_artist, "群星");
    });
}

#[test]
fn leaves_ambiguous_western_and_invalid_tags_alone() {
    for text in [
        "",
        "AC/DC",
        "Björk",
        "Beyoncé",
        "Café",
        "Sigur Rós",
        "Mötley Crüe",
        "Jóhann Jóhannsson",
        "Sæglópur",
        "中文",
        "ÖÐÎÄ²",
    ] {
        assert!(decode(text, "01").is_none(), "{text}");
    }
    assert!(decode("ÄÖÜß", "ÄÖÜß").is_none());
}

#[test]
fn short_titles_need_filename_or_another_gb_field() {
    let short = latin1(&gb("爱"));
    let artist = latin1(&gb("歌手"));
    let title = |path: &str, other| {
        let [title, ..] = corrections([Some(&short), other, None, None], Path::new(path));
        title
    };
    assert_eq!(title("01.mp3", None), None);
    assert_eq!(title("歌手 - 爱.mp3", None).as_deref(), Some("爱"));
    assert_eq!(title("01.mp3", Some(&artist)).as_deref(), Some("爱"));
    assert_eq!(title("01.mp3", Some(&latin1("歌手".as_bytes()))), None);
}

#[test]
fn mixes_chinese_with_ascii_and_gb18030_extensions() {
    let title = latin1(&gb("歌名 (Live)"));
    let artist = latin1(&gb("𠮷野"));
    let fixed = corrections(
        [Some(&title), Some(&artist), None, None],
        Path::new("01.mp3"),
    );
    assert_eq!(fixed[0].as_deref(), Some("歌名 (Live)"));
    assert_eq!(fixed[1].as_deref(), Some("𠮷野"));
}

#[test]
fn retries_offline_files_without_changing_unverified_rows() {
    let db = Mutex::new(db::init(Path::new(":memory:")).unwrap());
    let raw = latin1(&gb("中文测试"));
    sample(&v1(), |path| {
        let missing = path.with_extension("offline.mp3");
        db.lock().execute(
            "INSERT INTO tracks(path, title, format) VALUES (?1, ?2, 'MP3'), ('other.flac', ?2, 'FLAC')",
            params![missing.to_str().unwrap(), raw],
        ).unwrap();
        assert_eq!(repair_cache(&db).unwrap(), 0);
        db.lock()
            .execute(
                "UPDATE tracks SET path=?1 WHERE format='MP3'",
                [path.to_str().unwrap()],
            )
            .unwrap();
        assert_eq!(repair_cache(&db).unwrap(), 1);
        let tracks = db::list_tracks(&db.lock());
        assert_eq!(tracks[0].title, "中文测试");
        assert_eq!(tracks[1].title, raw);
    });
}

// 既测新导入，也测升级前旧库里只有文件名或乱码、时长为零的情况。
fn check_import(ext: &str, data: &[u8], old_title: Option<&str>) {
    sample_as(ext, data, |path| {
        let mut t = library::parse_track(path, path.parent().unwrap()).unwrap();
        assert_eq!(t.title, "中文测试", "{ext}");
        assert_eq!(t.artist, "歌手", "{ext}");
        let db = Mutex::new(db::init(Path::new(":memory:")).unwrap());
        t.title = old_title
            .unwrap_or(path.file_stem().unwrap().to_str().unwrap())
            .to_owned();
        t.artist.clear();
        t.album = "保留自定义专辑".into();
        if t.format == "OGG" {
            assert_eq!(t.duration, 1.0);
            t.duration = 0.0;
            t.sample_rate = 0;
        }
        db::upsert_track(&db.lock(), &t).unwrap();
        assert_eq!(repair_cache(&db).unwrap(), 1, "{ext}");
        let after = db::get_track_by_path(&db.lock(), &t.path).unwrap();
        assert_eq!(after.title, "中文测试", "{ext}");
        assert_eq!(after.artist, "歌手", "{ext}");
        assert_eq!(after.album, "保留自定义专辑");
        if t.format == "OGG" {
            assert_eq!(after.duration, 1.0);
            assert_eq!(after.sample_rate, 48000);
        }
    });
}

fn id3_header() -> Vec<u8> {
    let mut tag = v2(
        3,
        &[(b"TIT2", 0, &gb("中文测试")), (b"TPE1", 0, &gb("歌手"))],
    );
    tag.truncate(tag.len() - audio().len());
    tag
}

#[test]
fn aac_adts_reads_both_id3_versions() {
    let frames = [
        0xff, 0xf1, 0x50, 0x80, 0x01, 0xbf, 0xfc, 0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c,
    ]
    .repeat(32);
    let tail = v1().split_off(audio().len());
    check_import("aac", &[frames.clone(), tail].concat(), Some("ÖÐÎÄ²âÊÔ"));
    check_import("AAC", &[id3_header(), frames].concat(), Some("ÖÐÎÄ²âÊÔ"));
}

fn riff(key: &[u8; 4], content: &[u8]) -> Vec<u8> {
    let mut chunk = key.to_vec();
    chunk.extend((content.len() as u32).to_le_bytes());
    chunk.extend(content);
    if content.len() % 2 == 1 {
        chunk.push(0);
    }
    chunk
}

#[test]
fn wav_handles_padded_info_and_embedded_id3() {
    let mut body = b"WAVE".to_vec();
    body.extend(riff(
        b"fmt ",
        &[1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0],
    ));
    body.extend(riff(b"data", &[0; 320]));
    let mut info = b"INFO".to_vec();
    info.extend(riff(b"INAM", &gb("中文测试\0")));
    info.extend(riff(b"IART", &gb("歌手\0")));
    info.extend(riff(b"IPRD", "Björk\0".as_bytes()));
    let wave = riff(b"RIFF", &[body.clone(), riff(b"LIST", &info)].concat());
    check_import("wav", &wave, None);
    sample_as("wav", &wave, |p| {
        assert_eq!(
            library::parse_track(p, p.parent().unwrap()).unwrap().album,
            "Björk"
        );
    });
    body.extend(riff(b"id3 ", &id3_header()));
    check_import("WAV", &riff(b"RIFF", &body), Some("ÖÐÎÄ²âÊÔ"));
}

fn comments() -> Vec<u8> {
    let mut data = vec![0; 4]; // 空 vendor
    data.extend(3u32.to_le_bytes());
    for item in ["Title=中文测试", "ARTIST=歌手", "ALBUMARTIST=群星"] {
        let value = gb(item);
        data.extend((value.len() as u32).to_le_bytes());
        data.extend(value);
    }
    data
}

#[test]
fn flac_uses_vorbis_comments_and_falls_back_to_id3() {
    let mut flac = b"fLaC\x00\x00\x00\x22".to_vec();
    let mut stream = [0u8; 34];
    stream[10..18].copy_from_slice(&((44100u64 << 44) | (15 << 36) | 44100).to_be_bytes());
    flac.extend(stream);
    let tags = comments();
    flac.extend([0x84, 0, 0, tags.len() as u8]);
    flac.extend(tags);
    check_import("flac", &flac, None);
    flac.truncate(42);
    flac[4] = 0x80;
    check_import("flac", &[id3_header(), flac].concat(), Some("ÖÐÎÄ²âÊÔ"));
}

// 最小 Ogg 页，测试只读取元数据和最后一页采样位置，不解码音频。
fn page(seq: u32, flags: u8, granule: u64, data: &[u8]) -> Vec<u8> {
    assert!(data.len() <= 255);
    let mut p = b"OggS\0".to_vec();
    p.push(flags);
    p.extend(granule.to_le_bytes());
    p.extend(1u32.to_le_bytes());
    p.extend(seq.to_le_bytes());
    p.extend([0, 0, 0, 0, 1, data.len() as u8]);
    p.extend(data);
    p
}

#[test]
fn probes_opus_and_vorbis_and_reads_continued_comments() {
    for opus in [true, false] {
        let (head, mut tags) = if opus {
            (
                b"OpusHead\x01\x02\0\0\x80\xbb\0\0\0\0\0".to_vec(),
                b"OpusTags".to_vec(),
            )
        } else {
            let mut head = b"\x01vorbis\0\0\0\0\x02\x80\xbb\0\0".to_vec();
            head.resize(30, 0);
            (head, b"\x03vorbis".to_vec())
        };
        tags.extend(250u32.to_le_bytes());
        tags.extend([b'x'; 250]);
        tags.extend(&comments()[4..]);
        let mut data = page(0, 2, 0, &head);
        data.extend(page(1, 0, 0, &tags[..255]));
        data.extend(page(2, 1, 0, &tags[255..]));
        if !opus {
            data.extend(page(3, 0, 0, b"\x05vorbis"));
        }
        data.extend(page(if opus { 3 } else { 4 }, 4, 48000, &[0; 32]));
        for ext in ["ogg", "OGA"] {
            check_import(ext, &data, None);
        }
    }
}

fn atom(key: &[u8; 4], content: &[u8]) -> Vec<u8> {
    let mut out = (8 + content.len() as u32).to_be_bytes().to_vec();
    out.extend(key);
    out.extend(content);
    out
}

#[test]
fn mp4_family_only_reads_text_atoms_inside_ilst() {
    let mut items = Vec::new();
    for (key, text) in [
        (b"\xa9nam", "中文测试"),
        (b"\xa9ART", "歌手"),
        (b"\xa9alb", "专辑"),
        (b"aART", "群星"),
    ] {
        let mut value = vec![0, 0, 0, 1, 0, 0, 0, 0];
        value.extend(gb(text));
        items.extend(atom(key, &atom(b"data", &value)));
    }
    let mut meta = vec![0; 4];
    meta.extend(atom(b"ilst", &items));
    let mut data = atom(b"ftyp", b"M4A \0\0\0\0isom");
    data.extend(atom(b"mdat", &items)); // 相同字节在音频区不得识别为标签
    assert!(raw::read(
        &mut BufReader::new(std::io::Cursor::new(&data)),
        FileType::Mp4,
        Path::new("x.mp4")
    )
    .iter()
    .all(Option::is_none));
    data.extend(atom(b"moov", &atom(b"udta", &atom(b"meta", &meta))));
    for ext in ["m4a", "m4b", "mp4"] {
        sample_as(ext, &data, |p| {
            let tags = read(
                p,
                ParseOptions::new()
                    .read_properties(false)
                    .parsing_mode(lofty::config::ParsingMode::Relaxed),
            )
            .unwrap();
            assert_eq!(tags.text, ["中文测试", "歌手", "专辑", "群星"]);
        });
    }
}

#[test]
fn malformed_lengths_are_bounded_and_large_comments_are_skipped() {
    let extract = |data: Vec<u8>, kind| {
        raw::read(
            &mut BufReader::new(std::io::Cursor::new(data)),
            kind,
            Path::new("01"),
        )
    };
    let mut bad_box = b"\0\0\0\x01moov".to_vec();
    bad_box.extend(u64::MAX.to_be_bytes());
    let mut wav = b"RIFF\xff\xff\xff\xffWAVELIST\xff\xff\xff\xffINFO".to_vec();
    wav.extend(riff(b"INAM", &gb("不能越界")));
    for (kind, bad) in [
        (FileType::Mp4, bad_box),
        (FileType::Wav, wav),
        (FileType::Opus, b"OggS\0".to_vec()),
        (
            FileType::Flac,
            b"fLaC\x84\0\0\x08\xff\xff\xff\xff\0\0\0\0".to_vec(),
        ),
    ] {
        assert!(extract(bad, kind).iter().all(Option::is_none), "{kind:?}");
    }
    let mut block = vec![0; 4];
    block.extend(4u32.to_le_bytes());
    block.extend(70000u32.to_le_bytes());
    block.extend(vec![b'x'; 70000]);
    block.extend(&comments()[8..]);
    let mut flac = b"fLaC".to_vec();
    flac.extend((0x84000000 | block.len() as u32).to_be_bytes());
    flac.extend(block);
    let recovered = extract(flac, FileType::Flac);
    assert_eq!(recovered[0].as_deref(), Some("中文测试"));
    assert_eq!(recovered[3].as_deref(), Some("群星"));
}

#[test]
fn upgrades_only_confirmed_fields_and_preserves_library_state() {
    let data = v2(
        4,
        &[
            (b"TIT2", 0, &gb("中文测试")),
            (b"TPE1", 3, "ÖÐÎÄ".as_bytes()),
            (b"TALB", 0, &gb("专辑")),
            (b"TPE2", 0, &gb("群星")),
        ],
    );
    sample(&data, |path| {
        let db = Mutex::new(db::init(Path::new(":memory:")).unwrap());
        let mut t = library::parse_track(path, path.parent().unwrap()).unwrap();
        t.title = latin1(&gb("中文测试"));
        t.album = latin1(&gb("另一个专辑"));
        t.album_artist = latin1(&gb("群星"));
        db::upsert_track(&db.lock(), &t).unwrap();
        let id = db::get_track_by_path(&db.lock(), &t.path).unwrap().id;
        db::like_track(&db.lock(), id, true).unwrap();
        db::record_play(&db.lock(), id);

        assert_eq!(repair_cache(&db).unwrap(), 1);
        let after = db::get_track(&db.lock(), id).unwrap();
        assert_eq!(after.title, "中文测试");
        assert_eq!(after.artist, "ÖÐÎÄ");
        assert_eq!(after.album, t.album);
        assert_eq!(after.album_artist, "群星");
        assert_eq!((after.size, after.mtime), (t.size, t.mtime));
        assert!(after.liked);
        assert_eq!(after.play_count, 1);
        assert_eq!(repair_cache(&db).unwrap(), 0);
    });
}
