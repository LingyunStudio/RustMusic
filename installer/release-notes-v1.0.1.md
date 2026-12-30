# RustMusic v1.0.1

## Windows 新增便携版

- **免安装**可以下载 [Windows x64 便携 ZIP](https://github.com/LingyunStudio/RustMusic/releases/download/v1.0.1/RustMusic_1.0.1_x64-portable.zip)。先从托盘退出已运行的 RustMusic，再解压到可写目录，直接运行 `RustMusic-portable.exe`。请保留程序文件名。两种版本都需要 WebView2 运行时。
- 便携版的曲库、设置和默认缓存保存在程序旁的 `data` 文件夹，与安装版分开。登录凭据由 Windows 保管，换电脑后需要重新登录。升级时退出程序，用新版便携 ZIP 覆盖原目录，保留 `data`。
- **安装版**继续支持应用内更新。也可以下载 [Windows x64 安装包](https://github.com/LingyunStudio/RustMusic/releases/download/v1.0.1/RustMusic_1.0.1_x64-setup.exe)。

## 本地音乐与播放

- 修复 MP3、AAC、WAV、FLAC、OGG、OGA、M4A、MP4 和 M4B 中部分中文标签乱码或缺失的问题，改进内嵌歌词读取。已有曲库会在后台根据原文件修复异常记录，保留收藏和播放历史，原音频文件保持不变。
- 修复部分本地歌曲码率显示为 0、OGG Vorbis 播放异常和 Navidrome 曲库只显示前 500 首的问题。优化 B 站播放时的实时响度均衡，减少音量突变。

## 歌词、外观与设置

- 统一各窗口的歌词时间轴，长歌词可平滑滚动。改进桌面歌词拖动和双击操作，支持从 Windows 任务栏歌词唤起主窗口，优化任务栏定位、悬浮切换和缩略图播放控制。
- 迷你窗口可直接调音量、查看播放列表。皮肤支持分别调整内容区和播放栏配色，并可实时预览或重置。
- 设置页增加分区导航、全局字号和网络代理选项。改进在线音源和歌单的自适应列宽与当前播放标记。

---

[下载文件选择指南](https://github.com/LingyunStudio/RustMusic/blob/main/DOWNLOAD.md) | [Download Guide (English)](https://github.com/LingyunStudio/RustMusic/blob/main/DOWNLOAD.en.md)

欢迎在 [Issues](https://github.com/LingyunStudio/RustMusic/issues) 反馈问题，提交前请先阅读 [#17](https://github.com/LingyunStudio/RustMusic/issues/17)。
