//! Windows 窗口缩略图。DWM 负责悬停和窗口外框，Explorer 托管五个工具按钮。
use super::{render::FrameBuf, Mode, APP, AUTO_LINES, SHARED};
use crate::{engine::TrackInfo, i18n::pick};
use parking_lot::Mutex;
use std::path::Path;
use tauri::Manager;
use std::sync::{atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering}, Arc, LazyLock};
use windows::core::w;
use windows::Win32::{
    Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::{Dwm::*, Gdi::*},
    System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    UI::{HiDpi::GetDpiForWindow, Shell::*, WindowsAndMessaging::*},
};

const FIRST: u32 = 0x5300;
const ACTIONS: [&str; 5] = ["prev", "toggle", "next", "taskbar_cycle_mode", "dlyrics_toggle"];
static MAIN: AtomicIsize = AtomicIsize::new(0);
static CREATED: AtomicU32 = AtomicU32::new(0);
static REFRESH: AtomicU32 = AtomicU32::new(0);
static TOOLBAR_ADDED: AtomicBool = AtomicBool::new(false);
const RETRY_TIMER: usize = 0x52554d54;

#[derive(Clone, Copy, PartialEq)]
struct Buttons {
    playing: bool,
    mode: Mode,
    lyrics: bool,
    locked: bool,
    lang: crate::i18n::Lang,
}

#[derive(Default)]
struct Preview {
    title: String,
    album: String,
    artist: String,
    line: String,
    source: String,
    cover: Option<Arc<image::RgbImage>>,
    cover_source: CoverSource,
    buttons: Option<Buttons>,
}

static PREVIEW: LazyLock<Mutex<Preview>> = LazyLock::new(Default::default);

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
enum CoverSource {
    #[default]
    Missing,
    MediaControls,
    PlayerSmall,
    PlayerFull,
}

pub(crate) fn install(window: &tauri::WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = HWND(handle.0 as *mut _);
    unsafe {
        let created = RegisterWindowMessageW(w!("TaskbarButtonCreated"));
        let refresh = RegisterWindowMessageW(w!("RustMusic.Thumbnail.Refresh"));
        if created == 0 || refresh == 0 || !SetWindowSubclass(hwnd, Some(subclass), 1, 0).as_bool() {
            return;
        }
        CREATED.store(created, Ordering::Release);
        REFRESH.store(refresh, Ordering::Release);
        PREVIEW.lock().buttons = Some(Buttons {
            playing: false, mode: SHARED.lock().mode, lyrics: false, locked: false,
            lang: crate::i18n::current_lang(),
        });
        MAIN.store(hwnd.0 as isize, Ordering::Release);
        for attr in [DWMWA_FORCE_ICONIC_REPRESENTATION, DWMWA_HAS_ICONIC_BITMAP] {
            let _ = DwmSetWindowAttribute(hwnd, attr, (&1i32 as *const i32).cast(), 4);
        }
        // Tauri 在 setup 前可能已经显示主窗口并收到 TaskbarButtonCreated。
        let _ = PostMessageW(Some(hwnd), refresh, WPARAM(1), LPARAM(0));
    }
}

fn refresh(buttons: bool) {
    let main = MAIN.load(Ordering::Acquire);
    if main != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(main as *mut _)), REFRESH.load(Ordering::Acquire),
                WPARAM(buttons as usize), LPARAM(0));
        }
    }
}

fn decode_cover(path: &Path) -> Option<image::RgbImage> {
    // 部分 CDN 的文件后缀与图片格式不同，和 WebView 一样按内容识别。
    let image = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()?;
    Some(image.resize_to_fill(256, 256, image::imageops::FilterType::Lanczos3).into_rgb8())
}

// 返回 false 时才需要继续查找备选图片。解码前后均检查曲目，防止切歌时串图。
fn publish_cover(source: &str, path: &Path, priority: CoverSource) -> bool {
    {
        let p = PREVIEW.lock();
        if p.source != source || p.cover_source >= priority {
            return true;
        }
    }
    let Some(image) = decode_cover(path) else { return false };
    let mut p = PREVIEW.lock();
    if p.source == source && p.cover_source < priority {
        p.cover = Some(Arc::new(image));
        p.cover_source = priority;
        drop(p);
        refresh(false);
    }
    true
}

/// 播放栏下载完成时直接通知，无需轮询或等待系统媒体控件下载。
pub(crate) fn cover_ready(source: &str, path: &str) {
    publish_cover(source, Path::new(path), CoverSource::PlayerFull);
}

pub(crate) fn fallback_ready(source: &str, path: &Path) {
    publish_cover(source, path, CoverSource::MediaControls);
}

#[cfg(test)]
mod cover_tests {
    use super::*;

    #[test]
    fn player_cover_replaces_fallback_and_ignores_stale_results() {
        let path = std::env::temp_dir().join(format!("rustmusic-preview-{}.jpg", std::process::id()));
        let source = "https://example.invalid/album.jpg";
        PREVIEW.lock().source = source.into();
        let save = |red| {
            image::RgbImage::from_pixel(48, 64, image::Rgb([red, 0, 0]))
                .save_with_format(&path, image::ImageFormat::Png).unwrap();
        };
        save(20);
        fallback_ready(source, &path);
        assert_eq!(PREVIEW.lock().cover.as_ref().unwrap().get_pixel(0, 0)[0], 20);
        save(80);
        cover_ready("other", path.to_str().unwrap());
        assert!(PREVIEW.lock().cover_source == CoverSource::MediaControls);
        publish_cover(source, &path, CoverSource::PlayerSmall);
        save(90);
        cover_ready(source, path.to_str().unwrap());
        save(120);
        fallback_ready(source, &path);
        let mut p = PREVIEW.lock();
        assert_eq!(p.cover.as_ref().unwrap().get_pixel(0, 0)[0], 90);
        *p = Preview::default();
        std::fs::remove_file(path).unwrap();
    }
}

fn load_cover(source: &str) {
    if source.contains("://") {
        if let Some(state) = APP.get().and_then(|app| app.try_state::<crate::AppState>()) {
            let [full, alternate, small] = crate::cover::player_cover_paths(&state.cache_root(), source);
            if publish_cover(source, &full, CoverSource::PlayerFull)
                || publish_cover(source, &alternate, CoverSource::PlayerFull)
                || publish_cover(source, &small, CoverSource::PlayerSmall)
            {
                return;
            }
        }
    } else {
        let path = Path::new(source);
        if publish_cover(source, path, CoverSource::PlayerFull) { return; }
        if let Some(stem) = path.file_stem() {
            let small = path.with_file_name(format!("{}_s.jpg", stem.to_string_lossy()));
            publish_cover(source, &small, CoverSource::PlayerSmall);
        }
        return;
    }
    if let Some(path) = crate::smtc::cached_cover(source) {
        fallback_ready(source, &path);
    }
}

/// monitor 只比较曲目信息和当前行。进度帧不会触发 DWM 重绘。
pub(crate) fn sync(track: Option<&TrackInfo>, pos: u64, playing: bool, lyrics: bool, locked: bool) {
    if MAIN.load(Ordering::Acquire) == 0 { return; }
    let buttons = Buttons { playing, lyrics, locked, mode: SHARED.lock().mode, lang: crate::i18n::current_lang() };
    let mut p = PREVIEW.lock();
    let buttons_changed = p.buttons != Some(buttons);
    p.buttons = Some(buttons);
    let (title, album, artist, source) = track
        .map(|t| (t.title.as_str(), t.album.as_str(), t.artist.as_str(), t.cover.as_str()))
        .unwrap_or_default();
    let timeline = AUTO_LINES.lock();
    let line = if track.is_some() { timeline.current(pos, 0).map(|l| l.0).unwrap_or("") } else { "" };
    if !buttons_changed && p.title == title && p.album == album && p.artist == artist
        && p.line == line && p.source == source {
        return;
    }
    title.clone_into(&mut p.title);
    album.clone_into(&mut p.album);
    artist.clone_into(&mut p.artist);
    line.clone_into(&mut p.line);
    drop(timeline);
    if p.source != source {
        p.cover = None;
        p.cover_source = CoverSource::Missing;
        p.source = source.to_owned();
        if !source.is_empty() {
            let key = p.source.clone();
            let _ = std::thread::Builder::new().name("thumbnail-cover".into()).spawn(move || load_cover(&key));
        }
    }
    drop(p);
    refresh(buttons_changed);
}

unsafe extern "system" fn subclass(
    hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, id: usize, _: usize,
) -> LRESULT {
    match msg {
        WM_NCDESTROY => {
            let _ = KillTimer(Some(hwnd), RETRY_TIMER);
            TOOLBAR_ADDED.store(false, Ordering::Relaxed);
            MAIN.store(0, Ordering::Release);
            let _ = RemoveWindowSubclass(hwnd, Some(subclass), id);
        }
        WM_COMMAND if (wp.0 >> 16) as u32 == THBN_CLICKED => {
            let index = (wp.0 as u16 as u32).wrapping_sub(FIRST) as usize;
            if let (Some(action), Some(app)) = (ACTIONS.get(index), APP.get()) {
                crate::media_control::dispatch(app, action, None);
                return LRESULT(0);
            }
        }
        WM_DWMSENDICONICTHUMBNAIL => {
            let max_w = (lp.0 >> 16) as u16 as i32;
            let max_h = lp.0 as u16 as i32;
            if let Some(buf) = draw_preview(max_w, max_h) {
                if DwmSetIconicThumbnail(hwnd, buf.bmp, 0).is_ok() {
                    return LRESULT(0);
                }
            }
        }
        WM_TIMER if wp.0 == RETRY_TIMER => {
            let _ = KillTimer(Some(hwnd), RETRY_TIMER);
            if IsWindowVisible(hwnd).as_bool() {
                apply_toolbar(hwnd);
            }
            return LRESULT(0);
        }
        WM_SHOWWINDOW if wp.0 != 0 => refresh(true),
        WM_SIZE if wp.0 == SIZE_MINIMIZED as usize => refresh(true),
        _ if msg == CREATED.load(Ordering::Acquire) || msg == REFRESH.load(Ordering::Acquire) => {
            let created = msg == CREATED.load(Ordering::Acquire);
            if created {
                // Explorer 重建了任务栏按钮，原有工具栏随之失效。
                TOOLBAR_ADDED.store(false, Ordering::Relaxed);
            }
            if created || wp.0 != 0 || !TOOLBAR_ADDED.load(Ordering::Relaxed) {
                apply_toolbar(hwnd);
            }
            let _ = DwmInvalidateIconicBitmaps(hwnd);
            if !created { return LRESULT(0); }
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

unsafe fn apply_toolbar(hwnd: HWND) {
    let buttons = PREVIEW.lock().buttons;
    let Some(b) = buttons else { return };
    let added = TOOLBAR_ADDED.load(Ordering::Relaxed);
    match update_toolbar(hwnd, b, added) {
        Ok(()) => {
            TOOLBAR_ADDED.store(true, Ordering::Relaxed);
            let _ = KillTimer(Some(hwnd), RETRY_TIMER);
        }
        Err(_) => {
            TOOLBAR_ADDED.store(false, Ordering::Relaxed);
            // 创建与显示窗口时 Explorer 可能尚未完成注册。隐藏后由再次显示唤醒。
            if IsWindowVisible(hwnd).as_bool() {
                SetTimer(Some(hwnd), RETRY_TIMER, 1500, None);
            }
        }
    }
}

unsafe fn update_toolbar(hwnd: HWND, b: Buttons, added: bool) -> windows::core::Result<()> {
    let shell: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
    shell.HrInit()?;
    let mode = match b.mode {
        Mode::Order => pick("关闭循环", "Repeat off"),
        Mode::Repeat => pick("列表循环", "Repeat all"),
        Mode::Single => pick("单曲循环", "Repeat one"),
        Mode::Shuffle => pick("列表随机", "Shuffle"),
    };
    let lyrics = if !b.lyrics { pick("开启悬浮歌词", "Show lyrics") }
        else if b.locked { pick("解锁悬浮歌词", "Unlock lyrics") }
        else { pick("关闭悬浮歌词", "Hide lyrics") };
    let labels = [pick("上一首", "Previous"), if b.playing { pick("暂停", "Pause") } else { pick("播放", "Play") },
        pick("下一首", "Next"), mode, lyrics];
    let icons = [0xe892, if b.playing { 0xe769 } else { 0xe768 }, 0xe893, 0, '词' as u16];
    let size = (GetDpiForWindow(hwnd) as i32 / 6).clamp(16, 64);
    let mut buttons = [THUMBBUTTON::default(); 5];
    for (i, btn) in buttons.iter_mut().enumerate() {
        btn.iId = FIRST + i as u32;
        btn.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        let highlight = (i == 3 && b.mode != Mode::Order) || (i == 4 && b.lyrics);
        btn.hIcon = make_icon(size, icons[i], highlight, (i == 3).then_some(b.mode)).unwrap_or_default();
        for (dst, ch) in btn.szTip.iter_mut().zip(labels[i].encode_utf16()) {
            *dst = ch;
        }
    }
    // Update 即使成功也不代表已有按钮。首次必须先 Add，后续仅更新。
    let result = if added {
        shell.ThumbBarUpdateButtons(hwnd, &buttons)
    } else {
        shell.ThumbBarAddButtons(hwnd, &buttons)
    };
    for btn in buttons {
        if !btn.hIcon.is_invalid() { let _ = DestroyIcon(btn.hIcon); }
    }
    result
}

unsafe fn draw_text(dc: HDC, text: &mut [u16], mut area: RECT, px: i32, color: u32, bold: bool, icon: bool) {
    let font = CreateFontW(-px, 0, 0, 0, if bold {600} else {400}, 0, 0, 0,
        DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, 0,
        if icon {w!("Segoe MDL2 Assets")} else {w!("Microsoft YaHei UI")});
    if font.is_invalid() { return; }
    let old = SelectObject(dc, HGDIOBJ(font.0));
    let _ = SetBkMode(dc, TRANSPARENT);
    let _ = SetTextColor(dc, COLORREF(color));
    let align = if icon || (text.len() == 1 && area.left == 0) { DT_CENTER } else { DT_END_ELLIPSIS };
    DrawTextW(dc, text, &mut area, DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | align);
    SelectObject(dc, old);
    let _ = DeleteObject(HGDIOBJ(font.0));
}

unsafe fn make_icon(size: i32, glyph: u16, highlight: bool, mode: Option<Mode>) -> Option<HICON> {
    let mut buf = FrameBuf::new(size, size)?;
    buf.pixels().fill(0);
    if let Some(mode) = mode {
        for (pixel, alpha) in buf.pixels().iter_mut().zip(mode.mask(size as u32).as_raw()) {
            *pixel = *alpha as u32;
        }
    } else {
        draw_text(buf.dc, &mut [glyph], RECT {left:0,top:0,right:size,bottom:size}, size * 7 / 8,
            0xffffff, false, glyph != '词' as u16);
    }
    let light = super::render::resolve_color(None).0 == 0;
    for pixel in buf.pixels() {
        let a = *pixel & 255;
        let (r,g,b) = match (light,highlight) {
            (true,true) => (0,105,112), (false,true) => (67,223,190),
            (true,false) => (30,30,30), (false,false) => (248,248,248),
        };
        *pixel = (a << 24) | ((r*a/255)<<16) | ((g*a/255)<<8) | (b*a/255);
    }
    let mask = CreateBitmap(size,size,1,1,None);
    if mask.is_invalid() { return None; }
    let icon = CreateIconIndirect(&ICONINFO { fIcon: true.into(), hbmColor: buf.bmp, hbmMask: mask, ..Default::default() });
    let _ = DeleteObject(HGDIOBJ(mask.0));
    icon.ok()
}

unsafe fn draw_preview(max_w: i32, max_h: i32) -> Option<FrameBuf> {
    // Explorer 会把整张位图缩放到请求的矩形。保留宽高比，防止封面和文字被拉伸。
    if max_w < 80 || max_h < 48 { return None; }
    let longest = max_w.max(max_h).max(1200);
    let width = max_w * 1200 / longest;
    let height = max_h * 1200 / longest;
    if height < 48 { return None; }
    let mut buf = FrameBuf::new(width, height)?;
    let px = |v: i32| (v * height.min(width * 2 / 3) + 50) / 100;
    let p = PREVIEW.lock();
    let data = (p.title.clone(), p.album.clone(), p.artist.clone(), p.line.clone(), p.cover.clone());
    drop(p);
    let (title, album, artist, line, cover) = data;
    let side = px(56);
    let top = (height - px(100)) / 2;
    let area = |x, y, h| RECT {
        left: px(x), top: top + px(y), right: width - px(10), bottom: top + px(y + h),
    };
    let artist = if artist.trim().is_empty() { pick("未知歌手", "Unknown artist") } else { artist.trim() };
    let album = if album.trim().is_empty() { pick("未知专辑", "Unknown album") } else { album.trim() };
    let metadata = format!("{artist} <{album}>");
    let fallback = if title.is_empty() {pick("等待播放…","Waiting for playback…")} else {pick("暂无歌词","No lyrics")};
    let labels: [(&str, RECT, i32, COLORREF); 3] = [
        (if title.is_empty() { "RustMusic" } else { &title }, area(76, 8, 30), px(18), COLORREF(0xffffff)),
        (&metadata, area(76, 38, 26), px(14), COLORREF(0xd4c9bf)),
        (if line.is_empty() { fallback } else { &line }, area(10, 68, 28), px(16), COLORREF(0xbedf43)),
    ];
    if super::render::draw_thumbnail_labels(&buf, width, height, &labels).is_none() {
        buf.pixels().fill(0xff12171d);
        for (s, rect, font, color) in labels {
            draw_text(buf.dc, &mut s.encode_utf16().collect::<Vec<_>>(), rect, font, color.0, false, false);
        }
    }
    // 先等比裁为正方形，再对目标像素做滤波，避免最近邻抽样产生锯齿。
    if let Some(image) = &cover {
        let art = image::imageops::resize(
            image.as_ref(), side as u32, side as u32, image::imageops::FilterType::Lanczos3,
        );
        let pixels = buf.pixels();
        for (x, y, rgb) in art.enumerate_pixels() {
            let [r, g, b] = rgb.0;
            let index = (top + px(8) + y as i32) * width + px(10) + x as i32;
            pixels[index as usize] = u32::from_be_bytes([255, r, g, b]);
        }
    } else {
        draw_text(buf.dc, &mut [0xe8d6], RECT {left:px(10),top:top + px(8),right:px(66),bottom:top + px(64)}, px(26), 0xbedf43, false, true);
    }
    for pixel in buf.pixels() { *pixel |= 0xff000000; }
    Some(buf)
}
