//! Windows 便携包和安装包共用一个二进制，以打包时的文件名区分。
use std::path::Path;

#[cfg(windows)]
use std::{path::PathBuf, sync::OnceLock};

#[cfg(windows)]
static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn data_dir() -> Option<&'static Path> {
    #[cfg(windows)]
    return DATA_DIR.get().map(PathBuf::as_path);
    #[cfg(not(windows))]
    None
}

#[cfg(windows)]
fn portable_dir(exe: &Path) -> Option<PathBuf> {
    exe.file_name()?
        .eq_ignore_ascii_case("RustMusic-portable.exe")
        .then(|| exe.with_file_name("data"))
}

#[cfg(windows)]
pub fn prepare() -> std::io::Result<()> {
    let Some(dir) = portable_dir(&std::env::current_exe()?) else {
        return Ok(());
    };
    let profile = dir.join("WebView2");
    std::fs::create_dir_all(&profile)?;
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile);
    DATA_DIR.get_or_init(|| dir);
    Ok(())
}

#[cfg(all(test, windows))]
#[test]
fn only_portable_exe_uses_sibling_data() {
    let root = Path::new(r"C:\音乐 便携\RustMusic-portable.exe");
    assert_eq!(portable_dir(&root.join("rustmusic.exe")), None);
    assert_eq!(
        portable_dir(&root.join("rustmusic-PORTABLE.EXE")),
        Some(root.join("data"))
    );
}
