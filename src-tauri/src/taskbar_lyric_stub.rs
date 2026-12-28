//! 非 Windows 占位：任务栏歌词是 Windows 专属功能。

/// 共享的显示器列表命令返回类型。
#[derive(Debug, serde::Serialize)]
pub struct DisplayInfo {
    pub id: String,
    pub name: String,
    pub primary: bool,
    pub has_taskbar: bool,
}
