**Language / 语言**: [简体中文](README.md) | [English](README.en.md)

# RustMusic 🎵

A high-performance, crafted cross-platform desktop music player built with **Rust + Tauri 2 + React**.

![Rust](https://img.shields.io/badge/Rust-1.87%2B-DEA584?logo=rust&logoColor=white) ![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black) ![Node](https://img.shields.io/badge/Node-20%2B-5FA04E?logo=nodedotjs&logoColor=white) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6) ![License](https://img.shields.io/badge/license-Apache--2.0-blue)

![image-20261023115804740](https://cdn.jsdelivr.net/gh/LingyunStudio/LingyunImg@master/2026/10/upgit_20261023_1792727886.png)

## ✨ Features

### Playback Engine (Pure Rust)

- **Full-Format Decoding & Instant Seeking**: Native support for MP3 / FLAC / WAV / OGG (Vorbis) / M4A (AAC) / AAC / ALAC (Apple Lossless), plus MP4 / M4B containers (including Bilibili DASH fMP4, detected by file header with automatic selection of decodable audio tracks), decoded in pure Rust via `symphonia` with no FFmpeg dependency. Supports `O(1)` instant seeking across all formats and seamless low-level next-track preloading for local files.
- **Playback Controls & Speed**: Play / Pause / Previous / Next, instant timeline seeking, ±5s skip, smooth volume control, playback speed (5 presets from 0.75x to 2x with **WSOLA pitch-preserving time-stretching** toggle), and sleep timer.
- **10-Band Equalizer & Real-Time DSP**: Real-time 10-band parametric EQ (RBJ biquad filters) with built-in Pop / Rock / Classical / Jazz / Electronic / Vocal presets and full custom tuning, plus **Preamp gain**, **transparent soft-knee anti-clipping protection**, and **loudness leveling**. When enabled, Bilibili audio is leveled during playback without waiting for a complete download or requiring tags. Other sources use ReplayGain / R128 tags when available.
- **Output Devices & WASAPI Exclusive Mode**: Select a specific output device or follow the system default device automatically (hot-switches when headphones are plugged/unplugged). On Windows, optional **WASAPI Exclusive Mode** (disabled by default) bypasses the system mixer to output at the source's native sample rate across both local and online tracks (including Bilibili DASH streams), with instant seek / speed / device switching and automatic fallback with explanations on unsupported drivers (e.g. Bluetooth / network speakers). Automatically hidden on Linux.
- **Play Queue & Session Persistence**: Sequential / Repeat All / Repeat One / Shuffle modes; Play Next priority insertion, drag-to-reorder queue, Save Queue as Playlist, automatic pagination continuation for online sources, and full playback session persistence (restores last track, position, and queue across restarts).
- **Customizable Shortcuts & System Global Hotkeys**:
  - **In-app shortcuts (all customizable)**: Default `Space` Play/Pause, `Ctrl/⌘ + ←/→` Previous/Next, `←/→` Seek ±5s, `↑/↓` Volume, `M` Mute, `L` Toggle/Unlock Desktop Lyrics, `Ctrl/⌘ + F` Focus Search, `Ctrl/⌘ + K` Cross-Source Quick Search, `Esc` Exit Now Playing; track lists also support `Ctrl/⌘ + A` Select All and `Ctrl/⌘ + D` Clear Selection.
  - **Windows Global Hotkeys**: Native Win32 `RegisterHotKey` implementation (zero third-party dependencies) with customizable enable toggle and key bindings; works globally from any foreground app even when minimized to tray with WebView2 suspended (Play/Pause, Previous/Next, Volume Up/Down, Desktop Lyrics, and Like Current).

### Music Sources & Song Recognition

- **Cross-Source Quick Search (`Ctrl/⌘ + K`)**: Open the command-style quick search palette anywhere to search local library and online sources in one place and play or queue immediately.
- **NetEase / QQ Music / Kugou Online Libraries**:
  - Multi-category search across **Songs / Artists / Lyrics / Albums / Playlists**, live search suggestions & search history management, and drill-down views for artist top tracks, albums, and playlists with strict isolation across platforms.
  - Supports Top Charts, curated Playlists ("Discover"), Daily Mix & Personal FM (NetEase), playlist import, and "Favorites" sync; **per-source audio quality selection** (Standard 128k / HQ 320k / SQ Lossless FLAC / Hi-Res 24bit) based on your account entitlements with graceful fallback notifications.
  - QR code sign-in: app QR login for NetEase and Kugou; **dual QQ / WeChat QR login** with automatic token renewal for QQ Music.
- **Song Recognition (Dual Engine + 3-Source Matching)**: Built-in **Identify** view listening to system playback audio (Windows WASAPI Loopback) or microphone input; powered by a pure-Rust **NetEase native audio fingerprint primary engine** (`hyai_1.2.0`) with **Shazam cooldown fallback** (anti-aliasing low-pass resampling + AGC), returning matches in as fast as ~3.5 seconds and automatically finding playable tracks across NetEase, QQ Music, and Kugou in parallel.
- **Bilibili**: Direct keyword search (works without login, with Relevance / Most Played / Latest / Most Favorited sorting and pagination), paste video URL / BV ID / `b23.tv` short link to extract audio, browse creator spaces (uploads, collections & series) and signed-in favorite folders, load subtitles as lyrics, QR sign-in, and download to library; true progressive stream-on-download for DASH fMP4 (`.m4s`).
- **Navidrome (Subsonic API)**: Connect to self-hosted servers for Album browsing / All Songs / Search / Lyrics (prefers OpenSubsonic synchronized lyrics with legacy fallback) / Download; preserves view state across tab switches without reconnecting.
- **Local Library**:
  - Multi-folder parallel scanning (`rayon`), SQLite (WAL) persistence, incremental updates by `mtime`/`size`, automatic cleanup of missing files, and **real-time folder monitoring** (compatible with local disks and SMB/NAS network shares).
  - Supports **subfolder tree browsing** with resizable folder rail, pinning folders to the sidebar Playlists section, **List / Album Grid / Artist Grid views**, persistent sorting, and deleting files from disk (with confirmation).
  - **Metadata Parsing & Tag Editor**: Parses ID3v2 / FLAC / MP4 tags with smart filename fallback, plus a built-in **local audio tag editor** to update title, artist, album, album artist, track number, and year directly in the audio file.
  - **Smart Cover Art**: Extracts embedded artwork, auto-crops scanned white margins, deduplicates cached covers by content hash with orphan cleanup, and uses compact thumbnails in lists to minimize memory footprint.
- **Direct URLs, Unified Stream Cache & Batch Download**: Play arbitrary HTTP/HTTPS direct audio URLs (`m3u8` / HLS not yet supported); all online sources share the same stream-while-downloading cache feeding the audio engine (customizable cache directory with auto-migration and LRU eviction); supports single-track and **full-playlist batch downloading** (auto-created unique subfolders, rate limiting, and circuit-breaker protection).

### Lyrics

- **Word-by-Word & Bilingual Translations**: Supports sidecar `.lrc` files (auto-detecting UTF-8 / GBK / GB18030) and embedded lyrics tags; NetEase `yrc`, QQ `QRC` (encrypted/decrypted), and Kugou `KRC` decode into word-level karaoke timelines; **official bilingual translations are supported across all three sources (NetEase, QQ Music, and Kugou)** and cached locally in SQLite for instant replay.
- **Auto Lyrics Matching for Local Tracks**: Automatically searches NetEase, QQ, and Kugou in parallel, caches matched lyrics internally, allows manual candidate switching and timing offset adjustment, and optionally exports to sidecar `.lrc` files or embedded tags.
- **Four Lyrics Display Modes**:
  - **Full-Screen Now Playing**: Smooth scrolling, word-level highlighting, click-to-seek, 12-bucket cover-art adaptive backdrop with high-contrast typography, and lyrics source badges.
  - **Floating Desktop Lyrics**: Standalone transparent overlay with customizable sung / unsung / next-line colors, drag, resize, always-on-top, and click-through lock (`L` or tray menu to toggle/unlock); receives progress frames directly from Rust so it stays fluid even while the main window is suspended.
  - **Windows Taskbar Lyrics**: Native DirectWrite + Direct2D rendering embedded into the Windows taskbar, supporting all / specific monitor selection, automatic tray-width & theme adaptation, custom colors, and zero freeze during background sleep.
  - **Linux GNOME Top-Bar Lyrics**: Built-in GNOME Shell extension (compatible with GNOME 45–50), one-click install from Settings, docked cleanly next to tray icons with custom color support.

### Interface, Themes & Mini Player

- **Three UI Themes × Light / Dark Modes**: Switch freely between **Standard** (clean modern layout), **Skeuomorphic** (precision Hi-Fi hardware chassis, direct-drive vinyl turntable Now Playing page, sculpted CNC tonearm, and dual analog VU meters), and **Liquid Glass** (floating crystalline cards with optical edge-refraction filters), each tuned for both Light and Dark modes.
- **Deep Personalization**: 15 accent presets + custom color picker; **15 built-in skins** (13 vector scenes including the audio-reactive Vinyl Room skin + 2 illustrated holiday skins: Christmas Eve & Yule Hearth) + custom background image skins; adjustable skin opacity and text tone (`Auto / Light / Dark`); audio-reactive Vinyl skin driven by real-time Rust FFT (36 spectrum bars, beat ripples, and ambient glow).
- **Mini Player Mode**: One-click switch to a lightweight floating desktop mini window with free dragging, free resizing with **persistent window size & position**, always-on-top pin, and double-click restore; shows a real-time single-line lyric bar in compact mode and automatically expands into multi-line synced scrolling lyrics when resized taller across all three UI themes.
- **Responsive Ergonomics**: Narrow-window support with collapsible sidebar, balanced Bento two-column layout on wide Settings screens; sidebar unifies `Ctrl+K` quick search, Library / Liked / Recently Played / NetEase / QQ Music / Kugou / Identify / Online Sources (Bilibili · Navidrome · Direct URLs), and Playlists (with pinned local folders and batch management); Play Queue auto-tracks the active song and long lists show a floating "Locate Current" pill; Simplified Chinese / English UI with automatic OS language detection.

### Desktop Integration & Security

- **System Media Controls**: Windows SMTC (media keys & OS overlay with title / artist / cover / progress), Linux MPRIS (pure-Rust `zbus` for GNOME/KDE widgets & `playerctl`), and macOS Now Playing / media keys.
- **System Tray & Single-Instance Guard**: Cross-platform single-instance mutex prevents duplicate launches and brings the existing window to focus; tray menu provides window toggle, playback controls, desktop lyrics toggle/unlock, and Quit; close button can minimize to tray or quit directly, with automatic geometry persistence for main, mini, and desktop lyrics windows.
- **OS Credential Storage**: Login tokens (NetEase / QQ / Kugou / Bilibili) and Navidrome passwords are stored exclusively in the OS credential store (Windows Credential Manager / macOS Keychain / Linux Secret Service via `keyring`), never in plaintext.
- **Ed25519-Verified Auto-Updater** (Windows / Linux AppImage; macOS and Linux `.deb` guide to manual download): Checks GitHub Releases, selects the matching OS/architecture package, verifies both **SHA-256 and Ed25519 digital signature (`.sig`)**, and silently installs & restarts (atomic in-place replacement for AppImage); includes cross-platform proxy auto-detection (domestic music APIs bypass VPN proxies while GitHub update requests prefer system proxy with direct fallback).
- **Borderless Window & Drag-and-Drop**: Custom-drawn titlebar and drag-and-drop file/folder import directly into the library.

## 🏗️ Architecture

```text
├── index.html                   # Main window entry
├── desktop-lyrics.html          # Desktop lyrics overlay entry (Vite multi-page build)
├── .github/workflows/           # CI (3-platform tests) and Release (Linux / macOS cloud builds)
├── src/                         # React + TypeScript frontend
│   ├── components/              # PlayerBar / MiniPlayer / Sidebar / TrackList / NowPlaying (Standard & Skeuo)
│   │   ├── miniPlayer/          #   Mini lyric bar, multi-line lyrics, progress bar & responsive metrics
│   │   ├── playerBar/           #   Playhead, volume/sleep popovers, download strip
│   │   ├── sidebar/             #   Sidebar playlists & pinned local folders
│   │   ├── trackList/           #   Track list rows & context menus
│   │   └── ...                  #   AudioFxLayer, QuickSearchModal, TagEditorModal, LyricMatchModal, PlaylistPickerModal
│   ├── views/                   # Views (Library / OnlineLibrary / Recognize / PlaylistDetail / Settings / Sources)
│   │   ├── library/             #   Library header, folder filter bar & batch action bar
│   │   ├── online/              #   Online discover home, search header, multi-category results, QR login & row menu
│   │   ├── playlist/            #   Playlist header & track row items
│   │   ├── settings/            #   Domain-split Settings sections (General / Playback / Audio / Appearance / Storage / About)
│   │   └── sources/             #   Bilibili toolbar/space/follows/QR, Navidrome panel & Downloads panel
│   ├── desktop-lyrics/          # Standalone desktop lyrics window frontend
│   ├── hooks/                   # Shared hooks (NowPlaying controller, cross-source like, virtual list, drag reorder, locate pill)
│   ├── store/                   # Zustand store (full contract + playSession + domain folders)
│   │   ├── player/              #   Core playback, queue/play-next & audio settings slices
│   │   ├── ui/                  #   App bootstrap, playback state sync, session restore & UI slice
│   │   ├── online/              #   Online search, Bilibili & download actions slices
│   │   └── ...                  #   librarySlice, playlistSlice, settingsSlice, taskbar, menubar
│   ├── utils/                   # Shared utilities (formatting, cover color/cache, lyrics, menu positioning, online mappers, folders)
│   ├── skins/                   # 15 built-in skins & custom image skin management
│   ├── themes/                  # Three UI theme stylesheets (standard.css / skeuo.css / liquid.css)
│   ├── api.ts / fx.ts / i18n.ts / shortcuts.ts / theme.ts / types.ts
├── scripts/icon-tool/           # Icon generator tool (SVG source → master → multi-platform icons)
├── installer/                   # Windows packaging: Inno Setup script + build script + release notes
└── src-tauri/                   # Rust backend
    ├── examples/                # Debug & tooling examples (WASAPI probe, Bilibili decode, taskbar probe, Ed25519 signer)
    └── src/
        ├── main.rs              # Application wiring (window lifecycle, DWM styling, command registration, background tasks)
        ├── models.rs / i18n.rs  # Shared frontend/backend data models & backend zh/en localization
        ├── engine/              # Audio engine (mod core / output hot-swap / exclusive WASAPI / cache streaming LRU)
        ├── eq/                  # Real-time DSP (10-band biquad / preamp anti-clip / ReplayGain / wsola pitch-preserving speed)
        ├── commands/            # Tauri command handlers split by domain (zero cross-sibling imports: window / skin / cover /
        │   ├── download/        #   Single & playlist batch downloads (tag writing, rate limiting, filesystem safety)
        │   └── ...              #   desktop_lyrics / quality / playback / library / playlists / lyrics / netease / qq /
        │                        #   kugou / bilibili / navidrome / sources / recognize / settings / updater)
        ├── db/                  # SQLite (rusqlite, WAL) persistence layer (tracks / playlists / online / settings)
        ├── library/             # Local scanner (rayon parallel), lofty tags/covers, hash-deduped cache & folder watcher
        ├── netease/             # NetEase API client (weapi crypto, search, URLs, charts, Daily/FM, playlists, lyrics, login)
        ├── qq/                  # QQ Music API client (search, URLs, QRC/bilingual lyrics, charts, playlists, QQ/WeChat login)
        ├── kugou/               # Kugou API client (device ID, search, charts, lossless URLs, KRC/bilingual lyrics, QR login)
        ├── bilibili/            # Bilibili API client (keyword search, stream URLs, space/collections/favorites, subtitles, QR)
        ├── navidrome.rs         # Navidrome / Subsonic API client
        ├── recognize/           # Song recognition (WASAPI loopback/mic capture, NetEase native AFP primary, Shazam fallback)
        ├── taskbar_lyric/       # Windows taskbar lyrics (DirectWrite/Direct2D rendering, multi-monitor & anchor tracking)
        ├── desktop_lyrics.rs    # Desktop lyrics window management & geometry persistence
        ├── window_geom.rs       # Main & mini window geometry debounced persistence & multi-monitor DPI safeguards
        ├── webview_suspend.rs   # Main WebView2 suspend/resume (TrySuspend reclamation & queued wake delivery)
        ├── global_hotkey.rs     # Windows native RegisterHotKey system global hotkey thread
        ├── media_control.rs     # Unified media control & cross-window dispatch
        ├── smtc.rs / tray.rs    # System media controls (souvlaki: SMTC/MPRIS/Now Playing) & system tray
        ├── monitor.rs           # Playback progress emitter, track-end detection, taskbar/desktop lyric feed & hot-plug monitor
        ├── fx.rs                # Audio-reactive pipeline: PCM ring buffer → 2048-pt FFT → 36 bands/beat → fx://spectrum
        ├── wasapi_out.rs        # WASAPI exclusive output (format negotiation, alignment recovery, event-driven feed)
        ├── symdec.rs            # Direct symphonia decoder source (MP4/M4A/M4B, Bilibili DASH fMP4, instant packet seek)
        ├── streaming.rs         # Progressive stream-while-downloading cache reader
        ├── lyrics.rs / qrc.rs   # LRC / yrc / QRC / KRC word-synced parsing & bilingual translation merge
        ├── cover.rs / fs_util.rs / net.rs / credentials.rs / provider_auth.rs / quality_audit.rs / single_instance.rs
        └── updater.rs           # GitHub Release auto-updater (SHA-256 + Ed25519 verification + silent install / AppImage swap)
```

**Why Tauri 2**: Rust backend performance + Web-rendered polished UI; cross-platform builds target Windows, macOS (Apple Silicon / Intel), and Linux (x64 / arm64).

### 💡 Key Design Highlight: WebView2 TrySuspend Deep Sleep & Event-Driven Wake (Windows)

> Non-Windows note: WebKit (Linux WebKitGTK / macOS WKWebView) does not expose WebView2's `TrySuspend` API. On Linux and macOS, minimizing to tray simply hides the window while the WebView continues running in the background (all playback and tray controls work identically); only the WebView memory suspension optimization is Windows-specific.

Desktop apps built on hybrid frameworks (Tauri / Electron) commonly face a tradeoff between background playback and memory consumption:

- **Keeping the WebView always active**: Chromium / WebView2 renderer processes stay resident at 100+ MB of RAM;
- **Destroying the WebView**: Recreating the window incurs visible white-flash startup latency and loses frontend state (play queue, history stack, shuffle state) managed in Zustand.

RustMusic implements an **event-driven state wake + delayed re-suspend** architecture:

1. **Deep Freeze & Multi-Stage Memory Reclamation**: When the main window minimizes to the system tray, the backend invokes Windows' native `ICoreWebView2_3::TrySuspend` to freeze the renderer process and trims working sets (`EmptyWorkingSet`) to reclaim physical memory to a minimal footprint. Audio decoding, taskbar lyrics, desktop lyrics progress streaming, and Windows global hotkeys all run independently in Rust without touching the suspended UI.
2. **Precision Event-Driven Wake on Track Switch**: Queue ordering and play mode logic live in frontend Zustand. When the Rust monitor detects track completion (or receives a tray / SMTC / global hotkey skip command), `resume_main_webview` wakes the WebView and drains queued events (`player://ended`, etc.) once the JS runtime is ready—eliminating fixed-delay races.
3. **Automatic Delayed Re-Suspend**: Once Zustand dispatches the next track to the backend engine, `schedule_resuspend` quietly waits for inactivity before re-suspending the WebView, delivering seamless continuous background playback with minimal memory footprint.
4. **First-Paint Flicker-Free Restore**: When restoring from the tray, WebView2 wakes off-screen and waits for the frontend's first two painted frames handshake (`main_paint_ready`) before presenting and focusing the window, eliminating white flashes and transition artifacts.
5. **Low-Memory Foreground Footprint**: WebView2 launches with `--memory-usage-target-level=low`, paired with hash-deduplicated cover caches and on-demand thumbnail disposal; visual skin animations and FX layers run strictly on compositor properties (`transform`/`opacity`), while FFT analysis runs in Rust (2048-point FFT @ 30 Hz, ~0.3% single-core CPU).

## 📦 Download & Install

Head to [Releases](https://github.com/LingyunStudio/RustMusic/releases/latest) to download the installer for your platform (see [DOWNLOAD.en.md](DOWNLOAD.en.md) for a detailed file selection guide):

- **Windows** (10/11 x64): `RustMusic_<version>_x64-setup.exe` (Inno Setup installer)
- **macOS** (Apple Silicon / Intel, experimental): `RustMusic_<version>_aarch64.dmg` / `RustMusic_<version>_x64.dmg`
- **Linux** x64: `RustMusic_<version>_amd64.deb` (Debian/Ubuntu) or `RustMusic_<version>_amd64.AppImage` (portable, `chmod +x` to run)
- **Linux** arm64: `RustMusic_<version>_arm64.deb` or `RustMusic_<version>_aarch64.AppImage`

Existing installations receive in-app update prompts (automatically matching your platform/architecture, verifying both SHA-256 and Ed25519 `.sig` signature, and silently restarting on Windows and AppImage; Linux `.deb` and macOS link to the Releases page).

> **macOS Note (Experimental / Community Testing)**: macOS bundles are built via GitHub Actions without full local Mac regression testing or Apple code signing / notarization. If Gatekeeper blocks first launch: right-click `RustMusic.app` in Finder and choose **Open**; on newer macOS versions (such as Sequoia 15+) without that option, dismiss the dialog, open **System Settings → Privacy & Security**, and click **Open Anyway** at the bottom (or run `xattr -cr /Applications/RustMusic.app` in Terminal). Issue reports on macOS testing are welcome.

## 🚀 Development & Build

```bash
npm install          # Install frontend dependencies
npm run tauri dev    # Start dev mode (with HMR)
npm run tauri build  # Build release artifacts (Windows: exe; macOS: dmg; Linux: deb / AppImage)
                     # Windows Inno Setup installer uses installer/build.ps1 separately
```

Requirements: Rust **1.87+** (minimum required by `rodio 0.22`) and Node **20+**; Windows requires WebView2 Runtime (preinstalled on Win10/11). macOS requires Xcode Command Line Tools (`xcode-select --install`); `.dmg` targets macOS 11.0+ (`src-tauri/tauri.macos.conf.json`).

Linux also requires system build libraries (Debian / Ubuntu):

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
                 librsvg2-dev libxdo-dev libdbus-1-dev libasound2-dev \
                 pkg-config build-essential
```

(Other Rust D-Bus usage — MPRIS media controls — goes through pure-Rust `zbus`; audio output uses `cpal` via ALSA/PipeWire, hence `libasound2-dev`. WebKitGTK's media element depends on GStreamer plugins, so installing `sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good` is also recommended.)

Tests (matching CI):

```bash
npm run build                                          # Build frontend first (Tauri context embeds dist)
cd src-tauri && cargo test --bin rustmusic --locked
```

Tests marked `#[ignore]` require network access or local user app data and are skipped by default.

Additional notes:

- **Updating the app icon**: Edit `scripts/icon-tool/app-icon-new.svg` and regenerate from **inside the tool directory** (it has its own `package.json` and `render.js` uses relative paths):

  ```bash
  cd scripts/icon-tool
  npm install
  node render.js
  cd ../..
  npm run tauri icon scripts/icon-tool/icon-1024.png   # Regenerate all platform icons
  ```

- **Custom update repository**: Defaults to `LingyunStudio/RustMusic`; override with `RUSTMUSIC_UPDATE_REPO` (`owner/name`) for staging or internal repos.
- **Windows installer**: Install [Inno Setup 6](https://jrsoftware.org/isinfo.php), point `$Iscc` in `installer/build.ps1` to your local `ISCC.exe` (default `D:\InnoSetup6\ISCC.exe`), and run `powershell -ExecutionPolicy Bypass -File installer\build.ps1` (outputs to `installer/output/`; pass `-SkipBuild` to repackage existing binaries).
- **Release workflow**: Windows x64 packages are built and signed offline on the maintainer's machine (`installer/signing.key` never leaves local storage). Pushing a `v<version>` tag triggers `release.yml` to build **Linux (x64 / arm64) and macOS (Apple Silicon / Intel)** artifacts in the cloud and upload them to a draft Release; local Windows builds and offline `.sig` signatures are attached before publishing.

## ⚖️ Sources & Copyright

NetEase Cloud Music, QQ Music, and Kugou integrations access each platform solely using your own account according to your existing account entitlements, and **contain no features to bypass VIP or copyright restrictions**. Custom online sources rely on direct URLs added by the user that you have the right to stream. Please support licensed music.

## 📌 Roadmap

- [ ] HLS / m3u8 streaming support
- [ ] Lyrics translations for Navidrome
- [ ] Audio transcoding / batch tag editor
- [ ] Global hotkeys & auto-update polish for macOS / Linux
- [x] Bilingual lyrics translations for QQ Music / Kugou
- [x] Local audio tag editor
- [x] System-wide global hotkeys (Windows)
- [x] Linux builds (x64 / arm64)
- [x] macOS builds (experimental: Apple Silicon / Intel)

## 📄 License

Released under the [Apache-2.0](LICENSE) license.

`src-tauri/src/qrc.rs` (QQ QRC encrypted lyrics decoder) is adapted from the open-source [navidrome-lyrics-plugin](https://github.com/J0R6IT0/navidrome-lyrics-plugin) (MIT), integrated under Apache-2.0 while preserving the original copyright header.
