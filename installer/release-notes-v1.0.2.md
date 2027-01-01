# RustMusic v1.0.2

本次更新集中修复文件写入、播放队列和曲库同步问题，并降低后台运行时的内存占用。

## 升级提示

- **缓存目录已调整**。新版在所选目录下使用独立的 `RustMusicCache-v2` 文件夹。旧缓存会保留在原位置，可能继续占用磁盘空间。首次播放时会重新缓存。手动清理前请确认旧目录中没有个人文件或已下载的歌曲。
- Windows 用户可下载 [x64 安装包](https://github.com/LingyunStudio/RustMusic/releases/download/v1.0.2/RustMusic_1.0.2_x64-setup.exe) 或 [x64 便携 ZIP](https://github.com/LingyunStudio/RustMusic/releases/download/v1.0.2/RustMusic_1.0.2_x64-portable.zip)。更新便携版时请先从托盘退出程序，解压覆盖原目录并保留 `data` 文件夹。

## 文件与曲库

- 缓存清理和迁移只处理应用专用目录中符合规则的文件，避免误删其他文件。写入内嵌歌词前先编辑副本并检查音频，覆盖已有 LRC 歌词前会请求确认。
- 修复导入歌单时可能合并到同名自建歌单的问题。改进导入失败时的回滚和保存错误提示。
- 遇到网络磁盘断开或目录读取失败时，推迟标记缺失歌曲。改进长音频时长识别和下载记录与本地文件的关联。

## 播放与下载

- 修复快速切歌、清空队列、加载失败后重试时的播放状态错乱。存储空间充足时可恢复完整的大型播放队列和随机顺序。
- 改进下一曲预加载和音频设备重新连接后的恢复。减少后台切歌、悬浮歌词和迷你模式的内存占用。
- 区分不同音质及不同 Navidrome 服务器和账号的缓存。修复取消批量下载误伤单曲任务、最小化到托盘后下载队列停滞的问题。
- 改进 Windows 安装更新时的退出处理和 Linux AppImage 更新失败时的恢复。

---

[下载文件选择指南](https://github.com/LingyunStudio/RustMusic/blob/main/DOWNLOAD.md) | [Download Guide (English)](https://github.com/LingyunStudio/RustMusic/blob/main/DOWNLOAD.en.md)

欢迎在 [Issues](https://github.com/LingyunStudio/RustMusic/issues) 反馈问题，提交前请先阅读 [#17](https://github.com/LingyunStudio/RustMusic/issues/17)。
