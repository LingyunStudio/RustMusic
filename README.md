**语言 / Language**: [简体中文](README.md) | [English](README.en.md)

# RustMusic 🎵

一款用 **Rust + Tauri 2 + React** 打造的高性能、精美界面的跨平台桌面音乐播放器。

![Rust](https://img.shields.io/badge/Rust-1.87%2B-DEA584?logo=rust&logoColor=white) ![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black) ![Node](https://img.shields.io/badge/Node-20%2B-5FA04E?logo=nodedotjs&logoColor=white) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6) ![License](https://img.shields.io/badge/license-Apache--2.0-blue)

![image-20261023115804740](https://cdn.jsdelivr.net/gh/LingyunStudio/LingyunImg@master/2026/10/upgit_20261023_1792727886.png)

## ✨ 功能特性

### 播放引擎（纯 Rust）

- **全格式解码与瞬时定位**：原生支持 MP3 / FLAC / WAV / OGG(Vorbis) / M4A(AAC) / AAC / ALAC（Apple Lossless），另支持 MP4 / M4B 容器（含 B 站 DASH fMP4，按文件头识别并自动选取可解码音频轨），基于 `symphonia` 纯 Rust 解码、无 FFmpeg 依赖；全格式支持 `O(1)` 瞬时定位（seek），本地曲库支持底层无缝预载切歌
- **播放控制与倍速**：播放 / 暂停 / 上一首 / 下一首、瞬时拖动定位、快退 / 快进 5 秒、音量平滑调节、播放速度（0.75x–2x 五档，支持 **WSOLA 变速不变调** 与传统变调切换）、定时停止
- **10 段均衡器与实时 DSP**：基于 RBJ 双二阶滤波器的实时 10 段均衡器，内置流行 / 摇滚 / 古典 / 爵士 / 电子 / 人声预设与自定义调音，支持 **前置增益（Preamp）**、**透明软膝防削波保护（Anti-Clip）** 与 **响度均衡**。开启响度均衡后，B 站音频边播边调，无需完整缓存或响度标签。其他音源沿用 ReplayGain / R128 标签。
- **输出设备与 WASAPI 独占模式**：可选指定输出设备或跟随系统默认设备热切换（耳机插拔自动跟随）；Windows 额外支持 **WASAPI 独占模式**（可选，默认关闭），绕过系统混音器以源文件原生采样率直通输出，本地与全部在线音源（含 B 站 DASH 流）统一支持，独占会话内 seek / 倍速 / 切设备即时生效，不支持的设备（如蓝牙 / 网络音箱）自动回退并提示原因；Linux 上该项自动隐藏
- **播放队列与会话持久化**：顺序 / 列表循环 / 单曲循环 / 随机播放；支持「下一首播放」插队队列、队列拖拽排序、另存为歌单、分页列表自动翻页续播，以及退出保存 / 重启自动恢复上次播放曲目、进度与队列
- **可自定义快捷键与系统级全局热键**：
  - **应用内快捷键全可自定义**：默认 `Space` 播放 / 暂停、`Ctrl/⌘ + ←/→` 上/下一首、`←/→` 快退/快进 5 秒、`↑/↓` 音量、`M` 静音、`L` 桌面歌词开关 / 解锁、`Ctrl/⌘ + F` 聚焦搜索、`Ctrl/⌘ + K` 跨源聚合快搜、`Esc` 退出播放页；歌曲列表支持 `Ctrl/⌘ + A` 全选与 `Ctrl/⌘ + D` 取消选择
  - **Windows 系统级全局热键**：基于原生 Win32 `RegisterHotKey`（零第三方依赖），可自由开关与绑定键位；即使主窗口最小化到托盘且 WebView2 处于休眠状态，仍可在任意应用前景下触发播放 / 暂停、切歌、音量加减、桌面歌词与红心喜欢

### 音源与听歌识曲

- **跨源聚合快搜（`Ctrl/⌘ + K`）**：随时唤出全局快搜面板，一站式搜索本地资料库与在线音源并直接播放或加入队列
- **网易云 / QQ 音乐 / 酷狗三大在线曲库**：
  - 全面支持 **歌曲 / 歌手 / 歌词 / 专辑 / 歌单** 多类别搜索、实时搜索联想与最近搜索记录管理，支持下钻查看歌手热门曲、专辑曲目与歌单详情，三源状态严格隔离
  - 支持官方排行榜、歌单广场「随便听听」、每日推荐 / 私人 FM（网易云）、账号歌单导入与「我喜欢」同步；支持为三源 **独立设置播放音质**（标准 128k / HQ·极高 320k / SQ 无损 FLAC / Hi-Res 24bit），按账号既有权益获取并支持阶梯回退提示
  - 扫码登录：网易云与酷狗支持 App 扫码；QQ 音乐支持 **QQ / 微信双渠道扫码** 与凭证自动续期
- **听歌识曲（双引擎 + 三源匹配）**：内置独立「听歌识曲」页面，支持监听本机正在播放的系统音频（Windows WASAPI Loopback）或麦克风采集；采用纯 Rust **网易云原生音频指纹主引擎**（`hyai_1.2.0`）+ **Shazam 冷却兜底** 双引擎架构（含抗混叠低通重采样与 AGC 自动增益），最快约 3.5 秒出结果，并自动并行匹配网易云 / QQ 音乐 / 酷狗三源可播曲目
- **B 站**：支持直接输入关键词搜索视频（免登录可用，综合 / 最多播放 / 最新发布 / 最多收藏排序与翻页）、粘贴视频链接 / BV 号 / `b23.tv` 短链解析音频、UP 主空间浏览（投稿 / 合集 / 系列）、登录用户收藏夹浏览、视频字幕作歌词、扫码登录与下载入库；DASH fMP4（`.m4s`）支持低缓冲真正边下边播
- **Navidrome（Subsonic API）**：连接自建服务器，支持专辑库浏览 / 全曲库 / 搜索 / 歌词（优先 OpenSubsonic 同步歌词，旧版自动回退）/ 下载；页面状态切走再回原样恢复，无需重连
- **本地媒体库**：
  - 多文件夹并发扫描（rayon）、SQLite（WAL）持久化、按 `mtime`/`size` 增量更新、自动清理失效条目，并内置 **监控目录实时变更自动监听**（兼容本地磁盘与 SMB/NAS 映射盘）
  - 支持 **子目录分类浏览**、可拖动调整目录侧栏宽度、固定常用目录到侧边栏「播放列表」区、**列表 / 专辑墙 / 艺术家网格视图**、排序持久化与从硬盘直接删除歌曲（带二次确认）
  - **元数据与标签编辑**：解析 ID3v2 / FLAC / MP4 等标签（无标签按文件名智能回退），内置 **本地歌曲标签编辑器**，支持修改标题、艺术家、专辑、专辑艺术家、音轨号、年份并直接写回音频文件
  - **封面智能管理**：自动提取内嵌封面、自动裁切扫描白边、按内容哈希去重缓存并自动清理孤儿文件（列表使用小尺寸缩略图降低内存），无封面时展示动态渐变占位图
- **直链音源与统一流式缓存 / 批量下载**：支持添加任意 HTTP/HTTPS 音频直链播放（暂不支持 HLS / m3u8）；所有在线音源统一走边下边播缓存 → 播放引擎（支持自定义缓存目录与自动迁移、LRU 自动清理）；支持单曲与 **歌单整单批量下载**（自动创建不重名子目录，内置防风控限速与熔断保护）

### 歌词

- **全格式逐字与双语翻译**：支持同名 `.lrc` 文件（自动识别 UTF-8 / GBK / GB18030）与内嵌歌词标签；网易云 `yrc`、QQ `QRC`（加密解密）、酷狗 `KRC` 均解析为逐字时间轴，跟随播放逐字点亮；**网易云 / QQ 音乐 / 酷狗三大源全部支持官方双语翻译**，歌词与译文统一缓存至本地 SQLite，二次播放秒出
- **本地歌曲三源自动匹配**：支持自动并发搜索三源匹配歌词、内部缓存、手动切换候选歌词、歌词时间偏移微调，以及可选导出到本地 `.lrc` 或内嵌音频标签
- **四种歌词展示形态**：
  - **全屏播放页**：逐行滚动、逐字高亮、点击跳转，基于封面 12 桶主色提取的自适应背景与高对比歌词配色，并标注歌词来源徽章
  - **悬浮桌面歌词**：独立透明悬浮窗，支持自定义已唱 / 未唱 / 下一句配色、拖动、缩放、置顶、鼠标穿透锁定（`L` 键或托盘菜单解锁）；主窗口休眠期间由后端直接推送进度帧，保持流畅同步
  - **Windows 任务栏歌词**：DirectWrite + Direct2D 原生渲染嵌入任务栏，支持全部 / 指定显示器选择、自动跟随托盘宽度与任务栏深浅色、自定义颜色，后台休眠不冻结
  - **Linux GNOME 顶栏菜单栏歌词**：内置 GNOME Shell 扩展（兼容 45–50），设置页一键安装，自动贴靠托盘区域并支持自定义颜色

### 界面、主题与迷你模式

- **三大界面风格 × 深浅双模式**：自由切换 **标准（Standard）**、**复古拟物（Skeuomorphic）**（精密 Hi-Fi 硬件机箱、黑胶直驱唱机播放页、立体 CNC 唱臂与双通道动态模拟 VU 电平表）与 **液态玻璃（Liquid Glass）**（悬浮水晶卡片与光学边缘折射滤镜），每种风格均深度适配浅色 / 深色双模式
- **丰富个性化外观**：15 种内置强调色 + 自定义取色器；**15 款内置皮肤**（含「星夜」「极光」「水墨」「黑胶」等 13 款矢量场景，以及「圣诞夜」「暖冬壁炉」2 款高清插画皮肤）+ 自定义图片皮肤；支持皮肤透明度与文字色系（跟随主题 / 浅色 / 深色）调节；黑胶皮肤支持实时音频律动（引擎 FFT 驱动 36 段频谱柱、节拍涟漪与能量光晕）
- **迷你模式（Mini Player）**：一键切换独立轻量桌面小窗，支持自由拖拽、自由缩放并 **记忆窗口尺寸与位置**、窗口置顶与双击还原；紧凑态内置实时同步单行歌词条，拉高窗口自动展开多行同步滚动歌词，全面适配三套界面主题
- **流畅布局与效率交互**：支持窄窗与侧边栏折叠、宽屏设置页等高 Bento 双列布局；侧边栏集成 `Ctrl+K` 快搜、资料库 / 我喜欢 / 最近播放 / 网易云 / QQ 音乐 / 酷狗 / 听歌识曲 / 在线音源（B 站 · Navidrome · 直链）及播放列表（支持固定本地目录、批量多选管理）；播放队列自动跟踪当前歌曲，长列表自动浮现「回到当前歌曲」定位按钮；内置简体中文 / English 双语界面（自动检测系统语言与手动切换）

### 桌面集成与安全

- **系统媒体控制**：Windows 走 SMTC（媒体键与系统媒体浮窗展示曲名 / 艺术家 / 封面 / 进度）；Linux 走 MPRIS（纯 Rust `zbus`，兼容 GNOME/KDE 媒体控件与 `playerctl`）；macOS 集成系统「正在播放」与媒体键
- **系统托盘与单实例保护**：跨平台单实例互斥锁防止重复启动并自动唤回主窗；托盘菜单可显隐主窗、控制播放、开关 / 解锁桌面歌词与退出；关闭按钮可配置最小化到托盘或直接退出，主窗口 / 迷你窗 / 桌面歌词几何状态均自动持久化
- **凭据安全管理**：网易云 / QQ / 酷狗 / B 站登录凭证与 Navidrome 密码统一存入系统凭据管理器（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service `keyring`），不落明文
- **Ed25519 验签自动更新**（Windows / Linux AppImage；macOS 与 Linux `.deb` 引导手动下载）：自动检测 GitHub Release 并按平台与架构挑选安装包，应用内下载同时校验 **SHA-256 与 Ed25519 数字签名（`.sig`）** 后静默安装重启（AppImage 为原地原子替换）；内置跨平台代理自动探测（国内音源直连不受 VPN 影响，GitHub 更新代理优先并支持直连回退）
- **无边框窗口与拖拽导入**：自绘标题栏，支持直接将音频文件或文件夹拖入窗口导入资料库

## 🏗️ 架构

```text
├── index.html                   # 主窗口入口
├── desktop-lyrics.html          # 桌面歌词窗口入口（Vite 多页构建）
├── .github/workflows/           # CI（三平台单测）与 Release（Linux / macOS 云端打包）
├── src/                         # React + TypeScript 前端
│   ├── components/              # 播放栏 / 迷你模式 / 侧边栏 / 歌曲列表 / 播放页（标准 & 拟物黑胶）
│   │   ├── miniPlayer/          #   迷你窗歌词条、多行歌词、进度条与比例缩放计算
│   │   ├── playerBar/           #   播放进度条、音量/定时弹窗、下载进度条
│   │   ├── sidebar/             #   侧边栏播放列表与固定本地目录
│   │   ├── trackList/           #   歌曲列表行与上下文菜单
│   │   └── ...                  #   AudioFxLayer、QuickSearchModal、TagEditorModal、LyricMatchModal、PlaylistPickerModal 等
│   ├── views/                   # 页面视图（资料库 / 在线曲库 / 听歌识曲 / 播放列表 / 设置 / 音源）
│   │   ├── library/             #   本地曲库头栏、目录筛选条与批量操作条
│   │   ├── online/              #   在线曲库发现页、搜索头、多类别结果、扫码登录与行菜单
│   │   ├── playlist/            #   歌单头部与列表项
│   │   ├── settings/            #   按领域拆分的设置分区组件（通用 / 播放 / 音频硬件 / 外观歌词 / 存储 / 关于）
│   │   └── sources/             #   B 站工具栏/空间/关注/扫码、Navidrome 面板与下载管理面板
│   ├── desktop-lyrics/          # 桌面歌词独立窗口前端
│   ├── hooks/                   # 公共 hooks（NowPlaying 控制器、跨源红心同步、虚拟滚动、列表拖拽、定位药丸）
│   ├── store/                   # Zustand 状态管理（contract 契约 + playSession + 按领域拆分目录）
│   │   ├── player/              #   播放核心、队列/插队与音频设置切片
│   │   ├── ui/                  #   应用引导、播放状态同步、会话恢复与界面状态切片
│   │   ├── online/              #   在线搜索、B 站与下载任务切片
│   │   └── ...                  #   librarySlice、playlistSlice、settingsSlice、taskbar、menubar
│   ├── utils/                   # 公共工具层（格式化、封面取色与缓存、歌词解析、菜单定位、在线映射、目录树）
│   ├── skins/                   # 15 款内置皮肤与自定义图片皮肤管理
│   ├── themes/                  # 三套界面风格样式（standard.css / skeuo.css / liquid.css）
│   ├── api.ts / fx.ts / i18n.ts / shortcuts.ts / theme.ts / types.ts
├── scripts/icon-tool/           # 图标生成工具（SVG 源文件 → 母图 → 全平台图标）
├── installer/                   # Windows 打包：Inno Setup 脚本 + 一键构建脚本 + 各版本发布说明
└── src-tauri/                   # Rust 后端
    ├── examples/                # 调试与工具示例（WASAPI 探测、B 站解码、任务栏歌词探测、Ed25519 签名工具）
    └── src/
        ├── main.rs              # 应用装配（窗口生命周期、DWM 样式、命令注册、后台任务启动）
        ├── models.rs / i18n.rs  # 前后端共享数据模型与后端双语文案
        ├── engine/              # 音频引擎（mod 播放核心 / output 热切换 / exclusive WASAPI 独占 / cache 流式缓存）
        ├── eq/                  # 实时 DSP（10 段 biquad / 前置防削波 / ReplayGain / wsola 变速不变调）
        ├── commands/            # Tauri 命令层（按业务域拆分，严禁同级互调：window / skin / cover / desktop_lyrics /
        │   ├── download/        #   单曲与歌单批量下载（写标签、防风控限速与文件系统安全）
        │   └── ...              #   quality / playback / library / playlists / lyrics / netease / qq / kugou /
        │                        #   bilibili / navidrome / sources / recognize / settings / updater）
        ├── db/                  # SQLite（rusqlite、WAL）持久化分层（tracks / playlists / online / settings）
        ├── library/             # 本地曲库扫描（rayon 并行）、lofty 标签/封面提取、去重缓存与目录实时监听
        ├── netease/             # 网易云客户端（weapi 加密、搜索、取链、榜单、每日推荐/FM、歌单、歌词、登录）
        ├── qq/                  # QQ 音乐客户端（搜索、取链、QRC/双语歌词、榜单、歌单、QQ/微信双渠道登录）
        ├── kugou/               # 酷狗音乐客户端（设备指纹、搜索、榜单、无损取链、KRC/双语歌词、扫码登录）
        ├── bilibili/            # B 站客户端（关键词搜索、视频流解析、空间/合集/收藏夹、字幕、扫码登录）
        ├── navidrome.rs         # Navidrome / Subsonic 客户端
        ├── recognize/           # 听歌识曲（WASAPI Loopback/麦克风采集、网易云原生 AFP 主引擎、Shazam 兜底）
        ├── taskbar_lyric/       # Windows 任务栏歌词（DirectWrite/Direct2D 渲染、多屏与区域追踪）
        ├── desktop_lyrics.rs    # 桌面歌词窗口管理与几何持久化
        ├── window_geom.rs       # 主窗口与迷你模式窗口尺寸/位置防抖记忆与多屏 DPI 保护
        ├── webview_suspend.rs   # 主窗口 WebView2 挂起/恢复（TrySuspend 内存回收与事件唤醒队列）
        ├── global_hotkey.rs     # Windows 原生 RegisterHotKey 系统级全局热键线程
        ├── media_control.rs     # 统一媒体控制与跨窗口分发
        ├── smtc.rs / tray.rs    # 系统媒体控制（souvlaki：SMTC/MPRIS/Now Playing）与系统托盘
        ├── monitor.rs           # 播放进度推帧、自然播完检测、任务栏/桌面歌词直推与输出设备热插拔监听
        ├── fx.rs                # 音频律动管线：PCM 环形缓冲 → 2048 点 FFT → 36 频段/节拍 → fx://spectrum
        ├── wasapi_out.rs        # WASAPI 独占模式输出（格式协商、对齐恢复、事件驱动喂采样）
        ├── symdec.rs            # symphonia 直连解码源（MP4/M4A/M4B、B 站 DASH fMP4、按包瞬时 seek）
        ├── streaming.rs         # 在线音源边下边播流式读取器
        ├── lyrics.rs / qrc.rs   # LRC / yrc / QRC / KRC 逐字增强解析与双语译文合并
        ├── cover.rs / fs_util.rs / net.rs / credentials.rs / provider_auth.rs / quality_audit.rs / single_instance.rs
        └── updater.rs           # GitHub Release 自动更新（SHA-256 + Ed25519 验签 + 静默安装 / AppImage 原子替换）
```

**选型说明**：Tauri 2 = Rust 高性能后端 + Web 渲染的精美界面；构建覆盖 Windows、macOS（Apple Silicon / Intel）、Linux（x64 / arm64）。

### 💡 核心设计亮点：WebView2 TrySuspend 深度休眠与事件驱动后台切歌（Windows）

> 非 Windows 说明：WebKit（Linux WebKitGTK / macOS WKWebView）没有 WebView2 的 TrySuspend 机制，这两个平台上托盘隐藏只隐藏窗口、WebView 保持后台运行（播放事件与托盘控制路径全部照常工作），内存挂起优化仅在 Windows 上生效。

许多桌面开发者在处理混合架构（如 Tauri / Electron）的“后台播放与内存占用”时常面临两难：

- **常驻后台**：Chromium / WebView2 渲染进程常驻会吃掉上百 MB 内存；
- **销毁 WebView**：重新创建界面不仅有明显的白屏开销，且保存在前端状态机（Zustand）中的播放队列、历史回退栈与随机策略也会丢失。

RustMusic 设计了一套高效的**事件驱动状态唤醒 + 延迟重休眠**机制：

1. **深度冻结与多阶段内存回收**：当主窗口最小化至系统托盘时，后端触发 Windows 原生 `ICoreWebView2_3::TrySuspend` 冻结渲染进程，并结合工作集裁剪（`EmptyWorkingSet`）将物理内存即时回收至极低水平；音频解码播放、任务栏歌词、桌面歌词进度直推与系统级全局热键均由纯 Rust 线程独立驱动，不受 UI 休眠影响；
2. **切歌时精准状态唤醒**：播放队列及模式逻辑在前端 Zustand 中编排。当后端监控线程检测到曲目自然播完（或收到托盘 / SMTC / 全局热键切歌指令）时，通过 `resume_main_webview` 唤醒 WebView 并在 JS 运行时解冻就绪后按序投递事件队列（`player://ended` 等），避免固定延迟竞态；
3. **完成切歌后自动重新休眠**：前端驱动下一首曲目起播后，后台自动调度 `schedule_resuspend`（确认无连续交互后再次静默挂起），兼顾全自动后台连播与极低常驻内存；
4. **首帧就绪无感显窗**：从托盘恢复主界面时，先在离屏状态唤醒 WebView2 并等待前端完成首两帧绘制回执（`main_paint_ready`）后再置前显窗，彻底消除 Chromium 恢复时的白屏与过渡闪烁；
5. **前台低内存治理**：WebView2 以 `--memory-usage-target-level=low` 运行，配合封面内容哈希去重与预览缩略图按需回收；皮肤动效与音频律动层全部走合成器路径（`transform`/`opacity`），频谱分析在 Rust 引擎侧完成（2048 点 FFT @ 30Hz，约单核 0.3%）。

## 📦 下载安装

前往 [Releases](https://github.com/LingyunStudio/RustMusic/releases/latest) 下载对应平台安装包（不知道选哪个文件可查看 [下载文件选择指南](DOWNLOAD.md)）：

- **Windows**（10/11 x64）：`RustMusic_<版本>_x64-setup.exe`（Inno Setup 安装器）
- **macOS**（Apple Silicon / Intel，实验性支持）：`RustMusic_<版本>_aarch64.dmg` / `RustMusic_<版本>_x64.dmg`
- **Linux** x64：`RustMusic_<版本>_amd64.deb`（Debian/Ubuntu 系）或 `RustMusic_<版本>_amd64.AppImage`（免安装，`chmod +x` 后直接运行）
- **Linux** arm64：`RustMusic_<版本>_arm64.deb` 或 `RustMusic_<版本>_aarch64.AppImage`

已安装的旧版本会通过应用内自动更新提示升级（按平台与架构自动匹配安装包，下载后校验 SHA-256 与 Ed25519 数字签名 `.sig`，静默安装并重启；Linux `.deb` 安装与 macOS 会在弹窗中引导前往发布页手动下载）。

> **macOS 说明（实验性支持 / 社区测试中）**：macOS 安装包由 GitHub Actions 自动构建，维护者暂无 Mac 真机全量回归测试，且未做 Apple 代码签名与公证。首次打开若被系统拦截：可在「访达」中右键点图标选「打开」；若使用较新的 macOS（如 Sequoia 15+）未提供该选项，请先取消弹窗，再到「系统设置 → 隐私与安全性」底部点击「仍要打开」（或在终端执行 `xattr -cr /Applications/RustMusic.app`）。欢迎在 Issue 反馈 macOS 实机体验。

## 🚀 开发与构建

```bash
npm install          # 安装前端依赖
npm run tauri dev    # 开发模式（热更新）
npm run tauri build  # 构建发布版（Windows：exe；macOS：dmg；Linux：deb / AppImage）
                     # Windows 的 Inno 安装包另用 installer/build.ps1 打包
```

要求：Rust **1.87+**（依赖 `rodio 0.22` 的最低版本要求）、Node **20+**；Windows 需 WebView2 Runtime（Win10/11 通常自带）。macOS 需要 Xcode Command Line Tools（`xcode-select --install`），dmg 最低支持 macOS 11.0（见 `src-tauri/tauri.macos.conf.json`）。

Linux 还需要系统构建依赖（Debian / Ubuntu）：

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
                 librsvg2-dev libxdo-dev libdbus-1-dev libasound2-dev \
                 pkg-config build-essential
```

（Rust 侧的其它 D-Bus 用途——MPRIS 媒体控制——走纯 Rust 的 `zbus`；音频输出经 `cpal` 走 ALSA/PipeWire，故需要 `libasound2-dev`。WebKitGTK 的 WebView 内媒体元素依赖 GStreamer 插件，建议一并安装：`sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good`。）

测试（与 CI 一致）：

```bash
npm run build                                          # 先构建前端（tauri 上下文引用 dist）
cd src-tauri && cargo test --bin rustmusic --locked
```

标记为 `#[ignore]` 的用例需要联网或本机应用数据，默认不运行。

其他：

- **修改应用图标**：编辑 `scripts/icon-tool/app-icon-new.svg`，然后在**工具目录内**重新生成（图标工具有独立的 `package.json`，需先安装依赖；`render.js` 使用相对路径，必须在该目录下运行）：

  ```bash
  cd scripts/icon-tool
  npm install
  node render.js
  cd ../..
  npm run tauri icon scripts/icon-tool/icon-1024.png   # 重新生成全平台图标
  ```

- **自定义更新源**：自动更新源默认为 `LingyunStudio/RustMusic`，可用环境变量 `RUSTMUSIC_UPDATE_REPO`（`owner/name`）指向测试 / 内部仓库。
- **Windows 安装包**：需先安装 [Inno Setup 6](https://jrsoftware.org/isinfo.php)，并把 `installer/build.ps1` 中的 `$Iscc` 改成本机 `ISCC.exe` 的路径（默认 `D:\InnoSetup6\ISCC.exe`），然后运行 `powershell -ExecutionPolicy Bypass -File installer\build.ps1`（输出于 `installer/output/`；加 `-SkipBuild` 可跳过构建直接用现有产物打包）。
- **发布流程**：Windows x64 安装包由维护者本地打包并使用离线私钥签名（`installer/signing.key` 不出本机）；推送 `v<版本>` tag 触发 `release.yml` 在云端自动构建 **Linux（x64 / arm64）与 macOS（Apple Silicon / Intel）** 安装包并上传至草稿 Release，补齐本地 Windows 包与各平台离线 `.sig` 签名后手动转正发布。

## ⚖️ 音源与版权

网易云 / QQ 音乐 / 酷狗等集成仅以用户自己的账号访问平台、按账号既有权益播放，**不包含任何绕过会员 / 版权限制的功能**；自定义在线音源由用户自行添加**有权使用**的直链。请支持正版。

## 📌 Roadmap

- [ ] HLS / m3u8 流媒体支持
- [ ] Navidrome 歌词翻译
- [ ] 音频转码 / 标签批量编辑
- [ ] macOS / Linux 全局热键与自动更新完善
- [x] QQ 音乐 / 酷狗双语歌词翻译
- [x] 本地歌曲标签编辑
- [x] 系统级全局热键（Windows）
- [x] Linux 构建（x64 / arm64）
- [x] macOS 构建（实验性：Apple Silicon / Intel）

## 📄 许可证

本项目基于 [Apache-2.0](LICENSE) 许可证发布。

其中 `src-tauri/src/qrc.rs`（QQ QRC 歌词解密）来自开源项目 [navidrome-lyrics-plugin](https://github.com/J0R6IT0/navidrome-lyrics-plugin)（MIT），按 Apache-2.0 修改后并入，文件头部保留原始版权声明。
