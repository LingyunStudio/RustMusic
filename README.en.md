**Language / 语言**: [简体中文](README.md) | [English](README.en.md)

# RustMusic 🎵

A high-performance, crafted cross-platform desktop music player built with **Rust + Tauri 2 + React**.

![Release](https://img.shields.io/badge/release-v1.0.2-f0a24a) ![Rust](https://img.shields.io/badge/Rust-1.87%2B-DEA584?logo=rust&logoColor=white) ![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black) ![Node](https://img.shields.io/badge/Node-20%2B-5FA04E?logo=nodedotjs&logoColor=white) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6) ![License](https://img.shields.io/badge/license-Apache--2.0-blue)

![RustMusic v1.0.0 Four UI Themes Showcase](docs/images/themes-showcase-en.webp)

### 🐏 v1.0.0 Flagship Theme: Year of the Sheep (Dual-Mode Dynamic Edition)

Introducing **Vermilion Blossom** (Light) and **Moonlit Jade** (Dark)—a bespoke oriental theme combining original ink-landscape artwork with architectural hairline gold filigree. Its Now Playing stage features a zodiac jade astrolabe, cloud-striding auspicious sheep, and soaring cranes driven live by Rust's 2048-point FFT audio energy, complete with an independent stage-motion toggle.

![Year of the Sheep Light and Dark Modes](docs/images/sheep-dual-en.webp)

## ✨ Features

![RustMusic Core Capabilities Overview](docs/images/features-overview-en.png)

| Area | Highlights |
| --- | --- |
| **Pure-Rust Playback Engine** | Zero-FFmpeg decoding via `symphonia` (MP3 / FLAC / WAV / OGG / M4A / AAC / ALAC / Bilibili DASH fMP4), `O(1)` instant seeking across all formats, seamless local track preloading, 10-band EQ + anti-clipping + WSOLA pitch-preserving speed, **real-time loudness leveling for Bilibili**, hot-swappable output devices, and **Windows WASAPI Exclusive passthrough** |
| **Multi-Source Library & ID** | Local library (`rayon` parallel incremental scan, live folder watcher, folder tree, built-in tag editor, Album/Artist grids); NetEase / QQ Music / Kugou (multi-category search, charts, playlists, per-source quality, QR login); Bilibili search / BV / spaces / progressive DASH; Navidrome (Subsonic); direct URLs & batch playlist downloads; **NetEase AFP + Shazam dual-engine song recognition** |
| **4-Mode Karaoke & Bilingual Lyrics** | Sidecar `.lrc` (UTF-8/GBK), embedded tags & word-synced `yrc` / `QRC` / `KRC` karaoke, official bilingual translations across all three sources, auto matching for local tracks; **Full-Screen Now Playing, Floating Desktop Overlay, Windows Direct2D Taskbar Lyrics, and Linux GNOME Top-Bar Extension** |
| **Themes, Skins & Mini Player** | **Four UI Themes** (Standard / Skeuomorphic / Liquid Glass / Year of the Sheep) × Light & Dark modes, 15 accent presets + custom color picker, 15 built-in skins (including 36-band real-time FFT Vinyl) + custom wallpapers, unified smooth motion, and a **resizable Mini Player** with persistent geometry and auto-expanding multi-line lyrics |
| **OS Integration & Security** | Windows SMTC / Linux MPRIS (`zbus`) / macOS Now Playing; Windows native `RegisterHotKey` global shortcuts (working even while suspended to tray); `Ctrl/⌘+K` cross-source quick search; system tray & single-instance guard; OS keyring credential storage (no plaintext); **SHA-256 + Ed25519 (`.sig`) verified auto-updater** |

<details>
<summary><b>Expand full feature details & default keyboard shortcuts</b></summary>

### Playback Engine & Shortcuts
- **Playback Controls & Queue**: Play / Pause / Skip, instant timeline seek, ±5s jump, 0.75x–2x speed (with WSOLA pitch-preserving toggle), sleep timer (countdown / stop after track / stop after queue); Sequential / Repeat All / Repeat One / Shuffle, Play Next priority insertion, drag-to-reorder queue, Save as Playlist, automatic pagination continuation, and full session restore on restart.
- **In-App Shortcuts (all customizable)**: Default `Space` Play/Pause, `Ctrl/⌘ + ←/→` Prev/Next, `←/→` Seek ±5s, `↑/↓` Volume, `M` Mute, `L` Toggle/Unlock Desktop Lyrics, `Ctrl/⌘ + F` Focus Search, `Ctrl/⌘ + K` Cross-Source Quick Search, `Esc` Close Now Playing; track lists support `Ctrl/⌘ + A` Select All and `Ctrl/⌘ + D` Clear Selection; double-clicking the top bar exits fullscreen Now Playing.
- **Windows Global Hotkeys**: Native Win32 `RegisterHotKey` implementation (zero third-party dependencies) with custom bindings and enable toggle; works from any foreground app even when minimized to tray with WebView2 suspended.

### Online Sources, Local Library & Song Recognition
- **NetEase / QQ Music / Kugou**: Search across Songs / Artists / Lyrics / Albums / Playlists with live suggestions & history, Top Charts, Discover playlists, Daily Mix / Personal FM, and per-source audio quality (Standard 128k / HQ 320k / SQ Lossless FLAC / Hi-Res 24bit) strictly respecting your account entitlements with fallback alerts. App QR sign-in for NetEase & Kugou; dual QQ / WeChat QR login with auto token renewal for QQ Music.
- **Bilibili & Navidrome**: Bilibili keyword search without login (multi-sort & pagination), video URL / BV ID / `b23.tv` short links, creator spaces & favorite folders, subtitles as lyrics, QR sign-in, and download to library. Navidrome connects to self-hosted Subsonic servers for albums, tracks, search, OpenSubsonic synced lyrics, and downloads while preserving view state.
- **Song Recognition**: Captures system playback audio (Windows WASAPI Loopback) or microphone input through a pure-Rust NetEase native audio fingerprint primary engine (`hyai_1.2.0`) + Shazam cooldown fallback (anti-aliasing resampling + AGC), matching playable tracks across all three platforms in as fast as ~3.5 seconds.
- **Local Library**: SQLite WAL persistence, `mtime`/`size` incremental updates, live folder watcher (compatible with local disks and SMB/NAS shares), built-in audio tag editor, auto-cropped hash-deduplicated cover cache, and pinned local folders in the sidebar.

### Lyrics & Desktop Polish
- **Parsing & Caching**: Decodes sidecar `.lrc`, embedded tags, and word-synced bilingual lyrics cached in local SQLite for instant replay; local tracks auto-match across all 3 platforms with manual candidate switching, timing offset adjustment, and optional `.lrc` / embedded tag export.
- **Four Display Modes**: Adaptive 12-bucket cover-palette Now Playing view; click-through transparent desktop lyrics fed directly from Rust during sleep; native DirectWrite + Direct2D Windows taskbar lyrics with multi-monitor and theme adaptation; built-in GNOME Shell (45–50) top-bar extension on Linux.
- **Proxy & Verified Updates**: Cross-platform proxy auto-detection (domestic APIs connect directly bypassing VPNs while GitHub updates prefer system proxy with direct fallback). Windows and Linux AppImage verify both SHA-256 and Ed25519 `.sig` before silent upgrade; macOS and Linux `.deb` guide to manual Releases download.

</details>

## 🏗️ Architecture & Low-Memory Design

![RustMusic Architecture and WebView2 TrySuspend Lifecycle](docs/images/architecture-en.png)

**Why Tauri 2**: Pure-Rust backend performance + lightweight Web-rendered UI, targeting **Windows, macOS (Apple Silicon / Intel), and Linux (x64 / arm64)**.

<details>
<summary><b>Expand full project directory structure</b></summary>

```text
├── index.html                   # Main window entry
├── desktop-lyrics.html          # Desktop lyrics overlay entry (Vite multi-page build)
├── docs/images/                 # README visual showcase & architecture assets
├── tests/                       # Frontend regression tests (memory / playback / session / sheep-motion)
├── .github/workflows/           # CI (3-platform build & tests) and Release (Linux / macOS cloud builds)
├── src/                         # React 18 + TypeScript frontend
│   ├── components/              # PlayerBar / MiniPlayer / Sidebar / TrackList / NowPlaying (Standard, Skeuo & Sheep)
│   │   ├── sheep/               #   Year of the Sheep bespoke artwork, jade astrolabe, cranes & stage motion clock
│   │   ├── miniPlayer/          #   Mini lyric bar, multi-line lyrics, progress bar & responsive metrics
│   │   ├── playerBar/           #   Playhead, volume/sleep popovers, download strip
│   │   ├── sidebar/             #   Sidebar playlists & pinned local folders
│   │   ├── trackList/           #   Track list rows & context menus
│   │   └── ...                  #   MenuSurface, AudioFxLayer, QuickSearchModal, TagEditorModal, LyricMatchModal
│   ├── views/                   # Views (Library / OnlineLibrary / Recognize / PlaylistDetail / Settings / Sources)
│   │   ├── library/             #   Library header, folder filter bar & batch action bar
│   │   ├── online/              #   Online discover home, search header, multi-category results, QR login & row menu
│   │   ├── playlist/            #   Playlist header & track row items
│   │   ├── settings/            #   Domain-split Settings sections (General / Playback / Audio / Appearance / Storage / About)
│   │   └── sources/             #   Bilibili toolbar/space/follows/QR, Navidrome panel & Downloads panel
│   ├── desktop-lyrics/          # Standalone desktop lyrics window frontend
│   ├── hooks/                   # Shared hooks (NowPlaying controller, cross-source like, virtual list, drag reorder, locate pill)
│   ├── store/                   # Zustand store (contract + playSession + updateDialog + domain slices)
│   │   ├── player/              #   Core playback, queue/play-next & audio settings slices
│   │   ├── ui/                  #   App bootstrap, playback state sync, session restore & UI slice
│   │   ├── online/              #   Online search, Bilibili & download actions slices
│   │   └── ...                  #   librarySlice, playlistSlice, settingsSlice, taskbar, menubar
│   ├── utils/                   # Shared utilities (formatting, cover color/cache, lyrics, menu positioning, online mappers)
│   ├── skins/                   # 15 built-in skins & custom image skin management
│   ├── themes/                  # Four theme stylesheets + unified motion layer (standard / skeuo / liquid / sheep / motion.css)
│   └── api.ts / fx.ts / i18n.ts / shortcuts.ts / theme.ts / types.ts
├── scripts/icon-tool/           # Icon generator tool (SVG source → master → multi-platform icons)
├── installer/                   # Windows packaging: Inno Setup script + build script + release notes
└── src-tauri/                   # Rust backend
    ├── examples/                # Debug & tooling examples (WASAPI probe, Bilibili decode, taskbar probe, Ed25519 signer)
    └── src/
        ├── main.rs              # Application wiring (window lifecycle, DWM styling, command registration, background tasks)
        ├── models.rs / i18n.rs  # Shared frontend/backend data models & backend zh/en localization
        ├── engine/              # Audio engine (mod core / output hot-swap / exclusive WASAPI / cache streaming LRU)
        ├── eq/                  # Real-time DSP (10-band biquad / preamp anti-clip / leveler loudness / wsola speed)
        ├── commands/            # Tauri command handlers split by domain (zero sibling coupling; includes download/)
        ├── db/                  # SQLite (rusqlite, WAL) persistence layer (tracks / playlists / online / settings)
        ├── library/             # Local scanner (rayon parallel), lofty tags/covers, hash-deduped cache & folder watcher
        ├── netease/ qq/ kugou/  # Online music clients (search, URLs, charts, playlists, word-sync/bilingual lyrics, auth)
        ├── bilibili/            # Bilibili client (keyword search, stream URLs, space/collections/favorites, subtitles, QR)
        ├── navidrome.rs         # Navidrome / Subsonic API client
        ├── recognize/           # Song recognition (WASAPI loopback/mic capture, NetEase native AFP primary, Shazam fallback)
        ├── taskbar_lyric/       # Windows taskbar lyrics (DirectWrite/Direct2D rendering, multi-monitor & anchor tracking)
        ├── desktop_lyrics.rs    # Desktop lyrics window management & geometry persistence
        ├── window_geom.rs       # Main & mini window geometry debounced persistence & multi-monitor DPI safeguards
        ├── webview_suspend.rs   # Main WebView2 suspend/resume (TrySuspend reclamation & queued wake delivery)
        ├── global_hotkey.rs     # Windows native RegisterHotKey system global hotkey thread
        ├── media_control.rs / smtc.rs / tray.rs / monitor.rs / fx.rs / wasapi_out.rs / symdec.rs / streaming.rs
        ├── lyrics.rs / qrc.rs / cover.rs / fs_util.rs / net.rs / credentials.rs / provider_auth.rs / single_instance.rs
        └── updater.rs           # GitHub Release auto-updater (SHA-256 + Ed25519 verification + silent install / AppImage swap)
```

</details>

## 📦 Download & Install

Head to [Releases](https://github.com/LingyunStudio/RustMusic/releases/latest) to download the installer for your platform (see [DOWNLOAD.en.md](DOWNLOAD.en.md) for a detailed file selection guide):

| Platform | Architecture / Notes | Installer Filename | Auto-Update |
| --- | --- | --- | --- |
| **Windows** | 10 / 11 x64 (Inno Setup installer) | `RustMusic_<version>_x64-setup.exe` | ✅ Verified silent upgrade |
| **Windows Portable** | 10 / 11 x64 (extract and run, requires WebView2) | `RustMusic_<version>_x64-portable.zip` | Update manually and keep `data` |
| **Linux** | x64 / arm64 portable (`chmod +x` to run) | `RustMusic_<version>_{amd64,aarch64}.AppImage` | ✅ Verified atomic swap |
| **Linux** | Debian / Ubuntu (x64 / arm64) | `RustMusic_<version>_{amd64,arm64}.deb` | ↗ Guided manual download |
| **macOS** | Apple Silicon / Intel (experimental, macOS 11+) | `RustMusic_<version>_{aarch64,x64}.dmg` | ↗ Guided manual download |

> **macOS Note (Experimental / Community Testing)**: macOS bundles are built on GitHub Actions without Apple code signing or notarization. If Gatekeeper blocks first launch: right-click `RustMusic.app` in Finder and choose **Open**; on macOS Sequoia (15+), dismiss the prompt, open **System Settings → Privacy & Security**, and click **Open Anyway** at the bottom (or run `xattr -cr /Applications/RustMusic.app` in Terminal).

## 🚀 Development & Build

Requirements: Rust **1.87+** (minimum required by `rodio 0.22`) and Node **20+**; Windows requires WebView2 Runtime (preinstalled on Win10/11); macOS requires Xcode Command Line Tools (`xcode-select --install`).

```bash
npm install          # Install frontend dependencies
npm run tauri dev    # Start dev mode (with HMR)
npm run tauri build  # Build release artifacts (Windows Inno Setup uses installer/build.ps1)
```

Run the full test suite (matching CI):

```bash
npm run build                                          # Build frontend first (Tauri context embeds dist)
node --test "tests/*.test.mjs"                         # Frontend state & regression tests
cd src-tauri && cargo test --bin rustmusic --locked    # Rust backend unit tests
```

> Rust tests marked `#[ignore]` require network access or local app data and are skipped by default.

<details>
<summary><b>Expand Linux build dependencies, icon tooling & release workflow</b></summary>

### Linux System Build Dependencies (Debian / Ubuntu)

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
                 librsvg2-dev libxdo-dev libdbus-1-dev libasound2-dev \
                 pkg-config build-essential \
                 gstreamer1.0-plugins-base gstreamer1.0-plugins-good
```

(MPRIS uses pure-Rust `zbus`; audio output uses `cpal` via ALSA/PipeWire requiring `libasound2-dev`; GStreamer plugins are recommended for WebKitGTK media elements.)

### Additional Notes
- **Updating the app icon**: Edit `scripts/icon-tool/app-icon-new.svg` and regenerate from inside the tool directory:
  ```bash
  cd scripts/icon-tool && npm install && node render.js && cd ../..
  npm run tauri icon scripts/icon-tool/icon-1024.png
  ```
- **Custom update repository**: Defaults to `LingyunStudio/RustMusic`; override with `RUSTMUSIC_UPDATE_REPO` (`owner/name`).
- **Windows installer & releases**: Install [Inno Setup 6](https://jrsoftware.org/isinfo.php) and run `powershell -ExecutionPolicy Bypass -File installer\build.ps1` (writes the installer, portable ZIP and their `.sig` files to `installer/output/`. Use `-SkipBuild` to repackage). Pushing a `v<version>` tag triggers `release.yml` to build Linux & macOS bundles into a draft Release. Attach the local Windows packages and offline `.sig` signatures before publishing.

</details>

## ⚖️ Sources & Copyright

NetEase Cloud Music, QQ Music, and Kugou integrations access each platform solely using your own account according to your existing account entitlements, and **contain no features to bypass VIP or copyright restrictions**. Custom online sources rely on direct URLs added by the user that you have the right to stream. Please support licensed music.

## 📌 Roadmap

- [ ] HLS / m3u8 streaming support
- [ ] Lyrics translations for Navidrome
- [ ] Audio transcoding / batch tag editor
- [ ] Global hotkeys & auto-update polish for macOS / Linux
- [x] Year of the Sheep dual-mode dynamic theme
- [x] Real-time loudness leveling for Bilibili streams
- [x] Bilingual lyrics translations for QQ Music / Kugou
- [x] Local audio tag editor
- [x] System-wide global hotkeys (Windows)
- [x] Linux (x64 / arm64) & macOS (experimental: Apple Silicon / Intel) builds

## 📄 License

Released under the [Apache-2.0](LICENSE) license.

`src-tauri/src/qrc.rs` (QQ QRC encrypted lyrics decoder) is adapted from the open-source [navidrome-lyrics-plugin](https://github.com/J0R6IT0/navidrome-lyrics-plugin) (MIT), integrated under Apache-2.0 while preserving the original copyright header.
