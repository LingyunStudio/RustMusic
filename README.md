**语言 / Language**: [简体中文](README.md) | [English](README.en.md)

# RustMusic 🎵

一款用 **Rust + Tauri 2 + React** 打造的高性能、精美界面的跨平台桌面音乐播放器。

![Release](https://img.shields.io/badge/release-v1.0.2-f0a24a) ![Rust](https://img.shields.io/badge/Rust-1.87%2B-DEA584?logo=rust&logoColor=white) ![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black) ![Node](https://img.shields.io/badge/Node-20%2B-5FA04E?logo=nodedotjs&logoColor=white) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6) ![License](https://img.shields.io/badge/license-Apache--2.0-blue)

![RustMusic v1.0.0 四套界面风格展示](docs/images/themes-showcase-zh.webp)

### 🐏 v1.0.0 旗舰亮点：丁未祥羊 · 羊年限定双模式动态主题

全新推出浅色 **「丁未 · 朱梅迎春」** 与深色 **「丁未 · 青玉踏月」** 定制主题，融合东方山水原画与建筑级细金纹路；播放页配备未宫星仪玉盘、踏云祥羊与振翅飞鹤，随引擎 2048 点 FFT 音频能量实时律动，并支持播放页独立动效开关。

![丁未祥羊 · 浅色与深色双模式展示](docs/images/sheep-dual-zh.webp)

## ✨ 功能特性

![RustMusic 核心功能全景图](docs/images/features-overview-zh.png)

| 模块 | 核心亮点 |
| --- | --- |
| **纯 Rust 播放引擎** | `symphonia` 无 FFmpeg 全格式解码（MP3 / FLAC / WAV / OGG / M4A / AAC / ALAC / B 站 DASH fMP4）、全格式 `O(1)` 瞬时定位、本地预载无缝切歌、10 段 EQ + 防削波 + WSOLA 变速不变调、**B 站实时响度均衡**、设备热切换与 **Windows WASAPI 独占直通** |
| **全源曲库与识曲** | 本地媒体库（`rayon` 并行增量扫描、实时目录监听、子目录树、标签编辑、专辑/艺术家视图）；网易云 / QQ 音乐 / 酷狗（多类搜索、榜单、歌单、分源音质、扫码登录）；B 站搜视频/BV/收藏夹/DASH 边下边播；Navidrome（Subsonic）；直链与歌单批量下载；**网易云 AFP + Shazam 双引擎听歌识曲** |
| **四态逐字双语歌词** | LRC（UTF-8/GBK）/ 内嵌标签 / `yrc` / `QRC` / `KRC` 逐字卡拉 OK、三源官方双语翻译、本地曲库自动匹配；支持 **全屏播放页、悬浮桌面歌词、Windows Direct2D 任务栏歌词、Linux GNOME 顶栏扩展** |
| **主题外观与迷你窗** | **四套界面风格**（标准 / 复古拟物 / 液态玻璃 / 丁未祥羊）× 深浅双模式、15 种强调色 + 取色器、15 款内置皮肤（含实时 36 段 FFT 律动黑胶）+ 自定义皮肤、统一丝滑动效、可调尺寸记忆位置且拉高自动展开多行歌词的 **迷你模式** |
| **系统集成与安全** | Windows SMTC / Linux MPRIS（`zbus`）/ macOS Now Playing；Windows 原生 `RegisterHotKey` 全局热键（托盘休眠仍可用）；`Ctrl/⌘+K` 跨源快搜；系统托盘与单实例保护；OS 凭据管理器无明文存储；**SHA-256 + Ed25519（`.sig`）验签自动更新** |

<details>
<summary><b>展开完整功能细节与默认快捷键说明</b></summary>

### 播放引擎与快捷键
- **播放控制与队列**：播放/暂停/切歌、瞬时拖动、±5 秒快退快进、0.75x–2x 变速（支持 WSOLA 变速不变调）、定时停止（定时 / 播完当前曲 / 播完队列）；顺序 / 列表循环 / 单曲循环 / 随机播放、「下一首播放」插队、队列拖拽排序、另存为歌单、在线分页自动续播与重启会话完整恢复。
- **应用内快捷键（全可自定义）**：默认 `Space` 播放/暂停、`Ctrl/⌘ + ←/→` 上/下一首、`←/→` 快退/快进 5 秒、`↑/↓` 音量、`M` 静音、`L` 桌面歌词开关/解锁、`Ctrl/⌘ + F` 聚焦搜索、`Ctrl/⌘ + K` 跨源聚合快搜、`Esc` 退出播放页；歌曲列表支持 `Ctrl/⌘ + A` 全选与 `Ctrl/⌘ + D` 取消选择；全屏播放页双击顶部栏可快速退出全屏。
- **Windows 系统级全局热键**：基于原生 Win32 `RegisterHotKey`（零第三方依赖），可自由开关与改键；主窗口最小化至托盘且 WebView2 休眠时仍可在任意应用前景下操控播放、切歌、音量、桌面歌词与红心喜欢。

### 在线音源、本地库与识曲
- **网易云 / QQ 音乐 / 酷狗**：支持歌曲 / 歌手 / 歌词 / 专辑 / 歌单多类别搜索、实时联想与历史管理、榜单/歌单广场/每日推荐/私人 FM、分源音质（标准 128k / HQ 320k / SQ 无损 FLAC / Hi-Res 24bit，按账号既有权益获取并支持回退提示）；网易云与酷狗支持 App 扫码，QQ 音乐支持 QQ / 微信双渠道扫码与自动续期。
- **B 站与 Navidrome**：B 站支持免登关键词搜视频（多排序与翻页）、视频链接 / BV 号 / `b23.tv` 短链解析、UP 主空间与收藏夹、视频字幕作歌词、扫码登录与下载入库；Navidrome 支持专辑墙 / 全曲库 / 搜索 / OpenSubsonic 同步歌词与下载，切页无感保持状态。
- **听歌识曲**：监听 Windows WASAPI Loopback 系统内录或麦克风采集，采用纯 Rust 网易云原生音频指纹主引擎（`hyai_1.2.0`）+ Shazam 冷却兜底（抗混叠重采样 + AGC），最快约 3.5 秒识别并并行匹配三源可播曲目。
- **本地媒体库**：SQLite WAL 持久化、按 `mtime`/`size` 增量更新、目录变更实时监听（兼容本地与 SMB/NAS 映射盘）、内嵌标签编辑与写回、自动去白边与哈希去重封面缓存、支持固定本地目录到侧栏播放列表区。

### 歌词与桌面体验
- **歌词解析与缓存**：支持同名 `.lrc`、内嵌标签及三源逐字与官方译文，统一缓存至本地 SQLite 秒出；本地歌曲可并发匹配三源候选、微调时间偏移、导出 `.lrc` 或内嵌音频标签。
- **四种展示形态**：全屏播放页支持封面 12 桶自适应背景与高对比配色；悬浮桌面歌词支持鼠标穿透锁定与后端直推；Windows 任务栏歌词采用原生 DirectWrite + Direct2D 渲染，支持多屏选择与深浅自适应；Linux 内置 GNOME Shell（45–50）顶栏扩展一键安装。
- **代理与更新安全**：内置跨平台代理探测（国内音源直连不受 VPN 影响，GitHub 更新代理优先并支持直连回退）；Windows 与 Linux AppImage 支持应用内 SHA-256 + Ed25519 `.sig` 双重验签静默升级，macOS 与 Linux `.deb` 引导前往 Releases 手动更新。

</details>

## 🏗️ 架构与低内存设计

![RustMusic 系统架构与 WebView2 TrySuspend 深度休眠机制](docs/images/architecture-zh.png)

**技术选型**：Tauri 2 = 纯 Rust 高性能后端 + 轻量 Web 渲染界面，构建覆盖 **Windows、macOS（Apple Silicon / Intel）、Linux（x64 / arm64）**。

<details>
<summary><b>展开完整项目目录结构</b></summary>

```text
├── index.html                   # 主窗口入口
├── desktop-lyrics.html          # 桌面歌词窗口入口（Vite 多页构建）
├── docs/images/                 # README 展示图与架构图资产
├── tests/                       # 前端核心回归测试（memory / playback / session / sheep-motion）
├── .github/workflows/           # CI（三平台构建与单测）与 Release（Linux / macOS 云端打包）
├── src/                         # React 18 + TypeScript 前端
│   ├── components/              # 播放栏 / 迷你模式 / 侧边栏 / 歌曲列表 / 播放页（标准 & 拟物黑胶 & 丁未祥羊）
│   │   ├── sheep/               #   丁未祥羊专属原画、星仪玉盘、飞鹤与独立动效时钟
│   │   ├── miniPlayer/          #   迷你窗单/多行歌词、进度条与比例缩放计算
│   │   ├── playerBar/           #   播放进度条、音量/定时弹窗、下载进度条
│   │   ├── sidebar/             #   侧边栏播放列表与固定本地目录
│   │   ├── trackList/           #   歌曲列表行与上下文菜单
│   │   └── ...                  #   MenuSurface、AudioFxLayer、QuickSearchModal、TagEditorModal、LyricMatchModal 等
│   ├── views/                   # 视图页（资料库 / 在线曲库 / 听歌识曲 / 播放列表 / 设置 / 音源）
│   │   ├── library/             #   本地曲库头栏、目录筛选条与批量操作条
│   │   ├── online/              #   在线曲库发现页、搜索头、多类别结果、扫码登录与行菜单
│   │   ├── playlist/            #   歌单头部与列表项
│   │   ├── settings/            #   按领域拆分的设置分区组件（通用 / 播放 / 音频硬件 / 外观歌词 / 存储 / 关于）
│   │   └── sources/             #   B 站工具栏/空间/关注/扫码、Navidrome 面板与下载管理面板
│   ├── desktop-lyrics/          # 桌面歌词独立窗口前端
│   ├── hooks/                   # 公共 hooks（NowPlaying 控制器、跨源红心同步、虚拟滚动、列表拖拽、定位药丸）
│   ├── store/                   # Zustand 状态管理（contract + playSession + updateDialog + 按领域拆分目录）
│   │   ├── player/              #   播放核心、队列/插队与音频设置切片
│   │   ├── ui/                  #   应用引导、播放状态同步、会话恢复与界面状态切片
│   │   ├── online/              #   在线搜索、B 站与下载任务切片
│   │   └── ...                  #   librarySlice、playlistSlice、settingsSlice、taskbar、menubar
│   ├── utils/                   # 公共工具层（格式化、封面取色与缓存、歌词解析、菜单定位、在线映射、目录树）
│   ├── skins/                   # 15 款内置皮肤与自定义图片皮肤管理
│   ├── themes/                  # 四套界面风格样式 + 统一动效层（standard / skeuo / liquid / sheep / motion.css）
│   └── api.ts / fx.ts / i18n.ts / shortcuts.ts / theme.ts / types.ts
├── scripts/icon-tool/           # 图标生成工具（SVG 源文件 → 母图 → 全平台图标）
├── installer/                   # Windows 打包：Inno Setup 脚本 + 一键构建脚本 + 各版本发布说明
└── src-tauri/                   # Rust 后端
    ├── examples/                # 调试与工具示例（WASAPI 探测、B 站解码、任务栏歌词探测、Ed25519 签名工具）
    └── src/
        ├── main.rs              # 应用装配（窗口生命周期、DWM 样式、命令注册、后台任务启动）
        ├── models.rs / i18n.rs  # 前后端共享数据模型与后端双语文案
        ├── engine/              # 音频引擎（mod 播放核心 / output 热切换 / exclusive WASAPI 独占 / cache 流式缓存）
        ├── eq/                  # 实时 DSP（biquad 10段EQ / 前置防削波 / leveler 实时响度均衡 / wsola 变速不变调）
        ├── commands/            # Tauri 命令层（按业务域拆分，严禁同级互调；含 download 单曲与歌单批量下载）
        ├── db/                  # SQLite（rusqlite、WAL）持久化分层（tracks / playlists / online / settings）
        ├── library/             # 本地曲库扫描（rayon 并行）、lofty 标签/封面提取、去重缓存与目录实时监听
        ├── netease/ qq/ kugou/  # 三大在线曲库客户端（搜索、取链、榜单、歌单、逐字/双语歌词、登录）
        ├── bilibili/            # B 站客户端（关键词搜索、视频流解析、空间/合集/收藏夹、字幕、扫码登录）
        ├── navidrome.rs         # Navidrome / Subsonic 客户端
        ├── recognize/           # 听歌识曲（WASAPI Loopback/麦克风采集、网易云原生 AFP 主引擎、Shazam 兜底）
        ├── taskbar_lyric/       # Windows 任务栏歌词（DirectWrite/Direct2D 渲染、多屏与区域追踪）
        ├── desktop_lyrics.rs    # 桌面歌词窗口管理与几何持久化
        ├── window_geom.rs       # 主窗口与迷你模式窗口尺寸/位置防抖记忆与多屏 DPI 保护
        ├── webview_suspend.rs   # 主窗口 WebView2 挂起/恢复（TrySuspend 内存回收与事件唤醒队列）
        ├── global_hotkey.rs     # Windows 原生 RegisterHotKey 系统级全局热键线程
        ├── media_control.rs / smtc.rs / tray.rs / monitor.rs / fx.rs / wasapi_out.rs / symdec.rs / streaming.rs
        ├── lyrics.rs / qrc.rs / cover.rs / fs_util.rs / net.rs / credentials.rs / provider_auth.rs / single_instance.rs
        └── updater.rs           # GitHub Release 自动更新（SHA-256 + Ed25519 验签 + 静默安装 / AppImage 原子替换）
```

</details>

## 📦 下载安装

前往 [Releases](https://github.com/LingyunStudio/RustMusic/releases/latest) 下载对应平台安装包（不知道选哪个文件可查看 [下载文件选择指南](DOWNLOAD.md)）：

| 平台 | 架构 / 说明 | 安装包文件名 | 自动更新 |
| --- | --- | --- | --- |
| **Windows** | 10 / 11 x64（Inno Setup 安装器） | `RustMusic_<版本>_x64-setup.exe` | ✅ 应用内验签静默升级 |
| **Windows 便携版** | 10 / 11 x64（解压运行，需 WebView2） | `RustMusic_<版本>_x64-portable.zip` | 从发布页手动更新，保留 `data` |
| **Linux** | x64 / arm64 便携单文件（`chmod +x` 运行） | `RustMusic_<版本>_{amd64,aarch64}.AppImage` | ✅ 应用内验签原子替换 |
| **Linux** | Debian / Ubuntu 系（x64 / arm64） | `RustMusic_<版本>_{amd64,arm64}.deb` | ↗ 弹窗引导手动下载 |
| **macOS** | Apple Silicon / Intel（实验性支持，macOS 11+） | `RustMusic_<版本>_{aarch64,x64}.dmg` | ↗ 弹窗引导手动下载 |

> **macOS 说明（实验性支持 / 社区测试中）**：macOS 安装包由 GitHub Actions 自动构建且暂未做 Apple 代码签名与公证。首次打开若被拦截：可在「访达」中右键点图标选「打开」；macOS Sequoia（15+）可先取消弹窗，再到「系统设置 → 隐私与安全性」底部点击「仍要打开」（或在终端执行 `xattr -cr /Applications/RustMusic.app`）。

## 🚀 开发与构建

环境要求：Rust **1.87+**（`rodio 0.22` 最低要求）、Node **20+**；Windows 需 WebView2 Runtime（Win10/11 通常自带）；macOS 需 Xcode Command Line Tools（`xcode-select --install`）。

```bash
npm install          # 安装前端依赖
npm run tauri dev    # 开发模式（热更新）
npm run tauri build  # 构建发布版（Windows 的 Inno 安装包另用 installer/build.ps1 打包）
```

运行全量测试（与 CI 一致）：

```bash
npm run build                                          # 先构建前端（Tauri 上下文引用 dist）
node --test "tests/*.test.mjs"                         # 前端核心状态与回归测试
cd src-tauri && cargo test --bin rustmusic --locked    # Rust 后端单元测试
```

> 标记为 `#[ignore]` 的 Rust 用例需要联网或本机应用数据，默认不运行。

<details>
<summary><b>展开 Linux 构建依赖、图标工具与打包发布说明</b></summary>

### Linux 系统构建依赖（Debian / Ubuntu）

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
                 librsvg2-dev libxdo-dev libdbus-1-dev libasound2-dev \
                 pkg-config build-essential \
                 gstreamer1.0-plugins-base gstreamer1.0-plugins-good
```

（MPRIS 媒体控制走纯 Rust `zbus`；音频经 `cpal` 走 ALSA/PipeWire 需 `libasound2-dev`；WebKitGTK 媒体元素建议补充 GStreamer 插件。）

### 其他开发说明
- **修改应用图标**：编辑 `scripts/icon-tool/app-icon-new.svg` 后在工具目录内重新生成：
  ```bash
  cd scripts/icon-tool && npm install && node render.js && cd ../..
  npm run tauri icon scripts/icon-tool/icon-1024.png
  ```
- **自定义更新源**：默认为 `LingyunStudio/RustMusic`，可通过环境变量 `RUSTMUSIC_UPDATE_REPO`（`owner/name`）覆盖。
- **Windows 安装包与发布**：安装 [Inno Setup 6](https://jrsoftware.org/isinfo.php) 后运行 `powershell -ExecutionPolicy Bypass -File installer\build.ps1`（安装包、便携 ZIP 及各自的 `.sig` 签名输出至 `installer/output/`，加 `-SkipBuild` 跳过重新编译）。推送 `v<版本>` tag 触发 `release.yml` 云端构建 Linux 与 macOS 产物上传至草稿 Release，本地补齐 Windows 安装包、便携 ZIP 与离线 `.sig` 签名后转正发布。

</details>

## ⚖️ 音源与版权

网易云 / QQ 音乐 / 酷狗等集成仅以用户自己的账号访问平台、按账号既有权益播放，**不包含任何绕过会员 / 版权限制的功能**；自定义在线音源由用户自行添加**有权使用**的直链。请支持正版。

## 📌 Roadmap

- [ ] HLS / m3u8 流媒体支持
- [ ] Navidrome 歌词翻译
- [ ] 音频转码 / 标签批量编辑
- [ ] macOS / Linux 全局热键与自动更新完善
- [x] 丁未祥羊（羊年限定）双模式动态主题
- [x] B 站播放实时响度均衡
- [x] QQ 音乐 / 酷狗双语歌词翻译
- [x] 本地歌曲标签编辑
- [x] 系统级全局热键（Windows）
- [x] Linux（x64 / arm64）与 macOS（实验性：Apple Silicon / Intel）构建

## 📄 许可证

本项目基于 [Apache-2.0](LICENSE) 许可证发布。

其中 `src-tauri/src/qrc.rs`（QQ QRC 歌词解密）来自开源项目 [navidrome-lyrics-plugin](https://github.com/J0R6IT0/navidrome-lyrics-plugin)（MIT），按 Apache-2.0 修改后并入，文件头部保留原始版权声明。
