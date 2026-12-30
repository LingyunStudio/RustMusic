//! 旧曲库可能保存了乱码，也可能已经退回到文件名或空值。仅根据原标签
//! 核对后补回这些字段，不改动源文件、曲目 ID、收藏、播放历史和缺失状态。

use super::{corrections, fields, read, Fields};
use crate::library::metadata::filename_fields;
use lofty::config::{ParseOptions, ParsingMode};
use lofty::prelude::*;
use parking_lot::Mutex;
use rusqlite::{params, Connection};
use std::collections::HashSet;
use std::path::Path;

#[derive(Clone, PartialEq)]
struct Cached {
    id: i64,
    path: String,
    text: Fields,
    format: String,
    duration: f64,
    sample_rate: i64,
    bitrate: i64,
}

impl Cached {
    fn needs_properties(&self) -> bool {
        self.format == "OGG" && (self.duration <= 0.0 || self.sample_rate == 0 || self.bitrate == 0)
    }

    fn needs_check(&self) -> bool {
        let path = Path::new(&self.path);
        // MP3/AAC 的旧 ID3 不会因 GBK 被跳过。其余格式按可补读字段筛选。
        let native = match self.format.as_str() {
            "MP3" | "AAC" => &self.text[..0],
            "WAV" => &self.text[..3],
            _ => &self.text[..],
        };
        if !native.is_empty()
            && (native.iter().any(String::is_empty) || native[0] == filename_fields(path).0)
        {
            return true;
        }
        self.needs_properties()
            || corrections(self.text.each_ref().map(|s| Some(s.as_str())), path)
                .iter()
                .any(Option::is_some)
    }

    fn repair(&self) -> lofty::error::Result<Option<Self>> {
        let path = Path::new(&self.path);
        let options = ParseOptions::new()
            .parsing_mode(ParsingMode::Relaxed)
            .read_properties(self.needs_properties())
            .read_cover_art(false);
        let metadata = read(path, options)?;
        let file = &metadata.file;
        let original = fields(file.primary_tag().or_else(|| file.first_tag()));
        let (title, artist) = filename_fields(path);
        let fallback = [title, artist, "", ""];
        let mut updated = self.clone();
        for (i, value) in metadata.text.into_iter().enumerate() {
            if !value.is_empty()
                && (self.text[i].is_empty()
                    || self.text[i] == original[i]
                    || (self.text[0] == title && self.text[i] == fallback[i]))
            {
                updated.text[i] = value;
            }
        }
        if self.needs_properties() {
            let props = file.properties();
            if self.duration <= 0.0 {
                updated.duration = props.duration().as_secs_f64();
            }
            if self.sample_rate == 0 {
                updated.sample_rate = i64::from(props.sample_rate().unwrap_or_default());
            }
            if self.bitrate == 0 {
                updated.bitrate = i64::from(
                    props
                        .audio_bitrate()
                        .filter(|&v| v > 0)
                        .or(props.overall_bitrate())
                        .unwrap_or_default(),
                );
            }
        }
        Ok((updated != *self).then_some(updated))
    }
}

/// 小批读取，磁盘 IO 在锁外进行。下次启动只需重试暂时离线的文件。
pub(crate) fn repair_cache(db: &Mutex<Connection>) -> rusqlite::Result<usize> {
    const PENDING: &str = "local_tag_text_v2_pending";
    let retry: Option<HashSet<i64>> =
        crate::db::get_setting(&db.lock(), PENDING).and_then(|s| serde_json::from_str(&s).ok());
    if retry.as_ref().is_some_and(HashSet::is_empty) {
        return Ok(0);
    }
    let mut remaining = Vec::new();
    let mut cursor = 0i64;
    let mut changed = 0;
    loop {
        let mut pending = Vec::new();
        {
            let conn = db.lock();
            let mut query = conn.prepare(
                "SELECT id, path, title, artist, album, album_artist, format, duration, sample_rate, bitrate
                 FROM tracks WHERE id > ?1 AND format IN ('MP3','AAC','WAV','FLAC','OGG','M4A','M4B','MP4')
                 ORDER BY id LIMIT 128",
            )?;
            let mut rows = query.query([cursor])?;
            let start = cursor;
            while let Some(row) = rows.next()? {
                cursor = row.get(0)?;
                if retry.as_ref().is_some_and(|ids| !ids.contains(&cursor)) {
                    continue;
                }
                let entry = Cached {
                    id: cursor,
                    path: row.get(1)?,
                    text: [row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?],
                    format: row.get(6)?,
                    duration: row.get(7)?,
                    sample_rate: row.get(8)?,
                    bitrate: row.get(9)?,
                };
                if entry.needs_check() {
                    pending.push(entry);
                }
            }
            if cursor == start {
                break;
            }
        }
        let mut updates = Vec::new();
        for entry in pending {
            match entry.repair() {
                Ok(Some(fixed)) => updates.push((entry, fixed)),
                Ok(None) => {}
                Err(_) => remaining.push(entry.id),
            }
        }
        if updates.is_empty() {
            continue;
        }
        let conn = db.lock();
        let tx = conn.unchecked_transaction()?;
        for (entry, updated) in updates {
            // 等待 IO 时可能已被用户编辑或重扫，不覆盖并发提交的新值。
            let old = &entry.text;
            let fixed = &updated.text;
            changed += tx.execute(
                "UPDATE tracks SET title=?1, artist=?2, album=?3, album_artist=?4,
                    duration=CASE WHEN duration<=0 THEN ?11 ELSE duration END,
                    sample_rate=CASE WHEN sample_rate=0 THEN ?12 ELSE sample_rate END,
                    bitrate=CASE WHEN bitrate=0 THEN ?13 ELSE bitrate END
                 WHERE id=?5 AND path=?6 AND title=?7 AND artist=?8 AND album=?9 AND album_artist=?10",
                params![fixed[0], fixed[1], fixed[2], fixed[3], entry.id, entry.path, old[0], old[1], old[2], old[3],
                    updated.duration, updated.sample_rate, updated.bitrate],
            )?;
        }
        tx.commit()?;
    }
    crate::db::set_setting(
        &db.lock(),
        PENDING,
        &serde_json::json!(remaining).to_string(),
    );
    Ok(changed)
}
