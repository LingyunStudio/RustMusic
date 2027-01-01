//! Never truncate the user's original while editing metadata.
use std::path::Path;
use std::{fs, io};

pub(crate) static FILE_EDITS: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

fn snapshot(path: &Path) -> Result<Option<(u64, std::time::SystemTime)>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() && !m.permissions().readonly() => {
            Ok(Some((m.len(), m.modified().map_err(|e| e.to_string())?)))
        }
        Ok(_) => Err(crate::i18n::pick(
            "不能替换只读文件或链接",
            "Cannot replace a read-only file or link",
        )
        .into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

// The caller holds FILE_EDITS across reading and committing the metadata.
pub(crate) fn replace(
    path: &Path,
    audio: bool,
    overwrite: bool,
    edit: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let before = snapshot(path)?;
    if before.is_some() && !overwrite {
        return Err("LRC_EXISTS".into());
    }
    // Keep the extension for Lofty's format-specific probe (notably Ogg/FLAC).
    let suffix = format!(
        ".{}",
        path.extension().unwrap_or_default().to_string_lossy()
    );
    let temp = tempfile::Builder::new()
        .prefix(".rustmusic-edit-")
        .suffix(&suffix)
        .tempfile_in(path.parent().ok_or("Invalid file path")?)
        .map_err(|e| e.to_string())?;
    if audio {
        fs::copy(path, temp.path()).map_err(|e| e.to_string())?;
    }
    edit(temp.path())?;
    if audio && !crate::engine::has_audio_frame(temp.path()) {
        return Err(crate::i18n::pick(
            "写入后音频校验失败，已保留原文件",
            "Audio validation failed, original preserved",
        )
        .into());
    }
    if before != snapshot(path)? {
        return Err(crate::i18n::pick("文件已被修改，请重试", "File changed, retry").into());
    }
    if before.is_some() {
        let permissions = fs::metadata(path).map_err(|e| e.to_string())?.permissions();
        fs::set_permissions(temp.path(), permissions).map_err(|e| e.to_string())?;
    }
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    let committed = if before.is_none() {
        temp.persist_noclobber(path)
    } else {
        temp.persist(path)
    };
    committed.map(|_| ()).map_err(|e| e.to_string())
}

#[test]
fn failed_edits_preserve_original() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.lrc");
    fs::write(&path, "original").unwrap();
    assert_eq!(
        replace(&path, false, false, |_| panic!()).unwrap_err(),
        "LRC_EXISTS"
    );
    assert!(replace(&path, true, true, |_| Ok(())).is_err());
    assert!(replace(&path, false, true, |_| Err("io".into())).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "original");
    replace(&path, false, true, |tmp| {
        fs::write(tmp, "new").map_err(|e| e.to_string())
    })
    .unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), "new");
}
