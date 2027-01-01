//! A user-chosen directory is never itself a managed cache. Never adopt legacy
//! downloads/ or cover-cache/ folders: either may contain unrelated user data.
use std::path::{Path, PathBuf};
use std::{fs, io};

const OWNER: &str = ".rustmusic-cache-v2";
const SIGNATURE: &[u8] = b"RustMusic cache 2\n";

fn plain_dir(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        } // reparse point
    }
    meta.is_dir()
}

fn owned(root: &Path) -> bool {
    let marker = root.join(OWNER);
    plain_dir(root)
        && marker
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == SIGNATURE.len() as u64)
        && fs::read(marker).is_ok_and(|s| s == SIGNATURE)
}

pub fn prepare(base: &Path) -> io::Result<PathBuf> {
    use io::Write;
    let root = base.join("RustMusicCache-v2");
    fs::create_dir_all(&root)?;
    if !owned(&root) {
        if !plain_dir(&root) || fs::read_dir(&root)?.next().is_some() {
            return Err(io::Error::other("RustMusic cache directory already in use"));
        }
        fs::File::create_new(root.join(OWNER))?.write_all(SIGNATURE)?;
    }
    for sub in ["downloads", "cover-cache"] {
        let dir = root.join(sub);
        fs::create_dir_all(&dir)?;
        if !plain_dir(&dir) {
            return Err(io::Error::other("Invalid cache subdirectory"));
        }
    }
    Ok(root)
}

pub fn managed(dir: &Path) -> bool {
    plain_dir(dir) && dir.parent().is_some_and(owned)
}

fn hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn cover_name(name: &str) -> bool {
    let Some((stem, "jpg" | "png" | "jpeg" | "webp")) = name.rsplit_once('.') else {
        return false;
    };
    let h = stem.strip_suffix("_s").unwrap_or(stem);
    h.len() == 16 && hex(h)
}

pub fn audio_name(name: &str, partial: bool) -> bool {
    let mut parts = name.split('.');
    let key = parts.next().unwrap_or_default();
    let Some((id, quality)) = key.split_once('-') else {
        return false;
    };
    if id.len() != 64 || !hex(id) || quality.len() > 96 || !hex(quality) {
        return false;
    }
    if partial {
        parts.next().is_some_and(|s| s.parse::<u32>().is_ok())
            && parts.next().is_some_and(|s| s.parse::<u64>().is_ok())
            && parts.next() == Some("part")
            && parts.next().is_none()
    } else {
        matches!(
            parts.next(),
            Some(
                "mp3"
                    | "flac"
                    | "wav"
                    | "ogg"
                    | "oga"
                    | "m4a"
                    | "aac"
                    | "mp4"
                    | "m4b"
                    | "m4s"
                    | "bin"
            )
        ) && parts.next().is_none()
    }
}

pub fn entries(dir: &Path, accept: impl Fn(&str) -> bool) -> impl Iterator<Item = fs::DirEntry> {
    managed(dir)
        .then(|| fs::read_dir(dir).ok())
        .flatten()
        .into_iter()
        .flatten()
        .flatten()
        .filter(move |e| {
            e.file_type().is_ok_and(|t| t.is_file()) && e.file_name().to_str().is_some_and(&accept)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_owned_files_are_candidates() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let legacy = base.join("downloads");
        fs::create_dir(&legacy).unwrap();
        fs::write(legacy.join("personal.zip"), b"keep").unwrap();
        let root = prepare(base).unwrap();
        let dir = root.join("downloads");
        let key = "a".repeat(64) + "-64";
        let complete = format!("{key}.mp3");
        let part = format!("{key}.1.2.part");
        for name in ["song.mp3", "qq-personal.mp3", "my.part", &complete, &part] {
            fs::write(dir.join(name), b"content").unwrap();
        }
        assert_eq!(entries(&dir, |n| audio_name(n, false)).count(), 1);
        assert_eq!(entries(&dir, |n| audio_name(n, true)).count(), 1);
        assert_eq!(entries(&legacy, |_| true).count(), 0);
        fs::remove_file(root.join(OWNER)).unwrap();
        assert_eq!(entries(&dir, |_| true).count(), 0);
        assert!(prepare(base).is_err());
        assert!(legacy.join("personal.zip").exists());
    }
}
