//! 本地音乐曲库：音频扩展名识别、并发目录扫描、标签解析与封面去重管理。

mod covers;
mod metadata;
mod scanner;
pub(crate) mod write;
mod tags;

use std::path::Path;

#[allow(unused_imports)]
pub use crate::fs_util::norm_path;
#[allow(unused_imports)]
pub use covers::{gc_orphan_covers, migrate_cover_thumbs};
#[allow(unused_imports)]
pub use metadata::{parse_track, probe_replay_gain};
#[allow(unused_imports)]
pub use scanner::{migrate_local_tags, run_scan, spawn_folder_watcher, spawn_scan};
pub(crate) use tags::read_from_path;

pub const AUDIO_EXTS: [&str; 9] = [
    "mp3", "flac", "wav", "ogg", "oga", "m4a", "aac", "mp4", "m4b",
];

pub fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}
