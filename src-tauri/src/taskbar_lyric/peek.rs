//! DWM owns the size and lifetime of the thumbnail. Draw only on request.
//! Shell COM and the window subclass are main-thread only.
use super::{render::FrameBuf, transport::PEEK, *};
use std::sync::{Arc, LazyLock};
use tauri::{Emitter, Manager};
use windows::Win32::{
    Foundation::{COLORREF, RECT, SIZE},
    Graphics::{Dwm::*, Gdi::*},
    System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    UI::{Shell::*, WindowsAndMessaging::*},
};

#[derive(Clone, Default)]
struct Card {
    title: String,
    artist: String,
    album: String,
    line: String,
    fill: Option<u16>,
    source: String,
    art: Option<Arc<image::RgbImage>>,
    playback: Option<Playback>,
}

static CARD: LazyLock<Mutex<Card>> = LazyLock::new(Default::default);
static WINDOW: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
static REQUESTED: AtomicBool = AtomicBool::new(false);
static DELIVERED: AtomicBool = AtomicBool::new(false);
static ADDED: AtomicBool = AtomicBool::new(false);
static CREATED: LazyLock<u32> =
    LazyLock::new(|| unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) });
static CHANGED: LazyLock<u32> =
    LazyLock::new(|| unsafe { RegisterWindowMessageW(w!("RustMusic.Thumbnail.Refresh")) });

fn refresh(buttons: bool) {
    let window = WINDOW.load(Ordering::Acquire);
    if window != 0 {
        unsafe {
            let _ = PostMessageW(
                Some(HWND(window as *mut _)),
                *CHANGED,
                WPARAM(buttons as usize),
                LPARAM(0),
            );
        }
    }
}

pub(super) fn update(sample: cues::Sample<'_>, p: Playback) {
    let cues::Sample {
        title,
        artist,
        album,
        cover: source,
        line,
        fill,
    } = sample;
    let mut card = CARD.lock();
    let buttons = card.playback != Some(p);
    let new_art = source != card.source;
    // 超长歌词在缩略图内跟随 fill 横向滚动：按 2.5% 分桶触发重绘，短句则不因 fill 高频刷新 DWM 缩略图
    let scroll_step_changed =
        line.chars().count() > 14 && card.fill.map(|f| f / 25) != fill.map(|f| f / 25);
    card.fill = fill;
    if !buttons
        && !new_art
        && !scroll_step_changed
        && card.line == line
        && card.title == title
        && card.artist == artist
        && card.album == album
    {
        return;
    }
    card.playback = Some(p);
    title.clone_into(&mut card.title);
    artist.clone_into(&mut card.artist);
    album.clone_into(&mut card.album);
    line.clone_into(&mut card.line);
    if new_art {
        card.art = None;
        source.clone_into(&mut card.source);
    }
    drop(card);
    refresh(buttons);
    if new_art && !source.is_empty() {
        request_art(source);
    }
}

// New tracks probe the existing local caches once. A cold cache signals
// completion below, without polling the disk or downloading a second copy.
pub(crate) fn art_ready(source: &str) {
    let card = CARD.lock();
    if card.source != source || card.art.is_some() {
        return;
    }
    drop(card);
    request_art(source);
}

fn request_art(source: &str) {
    let url = source.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(state) = APP.get().and_then(|a| a.try_state::<crate::AppState>()) else {
            return;
        };
        let local = std::path::Path::new(&url);
        let path = if local.is_absolute() {
            Some(local.to_owned())
        } else {
            crate::cover::cached_art(&state.cache_root(), &url)
                .or_else(|| crate::smtc::cached_art(&url))
        };
        let Some(decoder) =
            path.and_then(|p| image::ImageReader::open(p).ok()?.with_guessed_format().ok())
        else {
            return;
        };
        let Ok(img) = decoder.decode() else { return };
        let art = img
            .resize_to_fill(224, 224, image::imageops::FilterType::Triangle)
            .into_rgb8();
        let mut card = CARD.lock();
        if card.source == url {
            card.art = Some(Arc::new(art));
            refresh(false);
        }
    });
}

pub(crate) fn attach(window: &tauri::WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    // A subclass must be installed by the thread that owns the HWND.
    let id = handle.0 as isize;
    if let Err(e) = window.run_on_main_thread(move || attach_hwnd(HWND(id as *mut _))) {
        eprintln!("[thumbnail] {e}");
    }
}

fn attach_hwnd(hwnd: HWND) {
    unsafe {
        if !SetWindowSubclass(hwnd, Some(subclass), 1, 0).as_bool() {
            eprintln!("[thumbnail] cannot attach window subclass");
            return;
        }
        WINDOW.store(hwnd.0 as isize, Ordering::Release);
        configure(hwnd);
    }
    refresh(true);
}

unsafe fn configure(hwnd: HWND) {
    for attr in [DWMWA_HAS_ICONIC_BITMAP, DWMWA_FORCE_ICONIC_REPRESENTATION] {
        if let Err(e) = DwmSetWindowAttribute(hwnd, attr, (&1u32 as *const u32).cast(), 4) {
            eprintln!("[thumbnail] DwmSetWindowAttribute {attr:?}: {e}");
        }
    }
}

unsafe extern "system" fn subclass(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    match msg {
        WM_NCDESTROY => {
            WINDOW.store(0, Ordering::Release);
            ADDED.store(false, Ordering::Release);
            let _ = RemoveWindowSubclass(hwnd, Some(subclass), id);
        }
        WM_COMMAND if (wp.0 >> 16) as u32 == THBN_CLICKED => {
            if let Some(key) = PEEK.get((wp.0 & 65535).wrapping_sub(1)) {
                key.trigger();
                return LRESULT(0);
            }
        }
        WM_DWMSENDICONICTHUMBNAIL => {
            REQUESTED.store(true, Ordering::Release);
            let w = ((lp.0 >> 16) & 65535).min(1024) as i32;
            let h = (lp.0 & 65535).min(640) as i32;
            let card = CARD.lock().clone();
            if let Some(buf) = draw(&card, w, h) {
                match DwmSetIconicThumbnail(hwnd, buf.bmp, 0) {
                    Ok(()) => {
                        // Only the first successful handoff changes the settings status.
                        // Keep WebView dispatch out of the DWM window procedure.
                        if !DELIVERED.swap(true, Ordering::AcqRel) {
                            if let Some(app) = APP.get() {
                                tauri::async_runtime::spawn(async move {
                                    let _ = app.emit_to("main", "taskbar://thumbnail-accepted", ());
                                });
                            }
                        }
                        return LRESULT(0);
                    }
                    Err(e) => eprintln!("[thumbnail] DwmSetIconicThumbnail: {e}"),
                }
            }
        }
        n if n != 0 && n == *CREATED => {
            ADDED.store(false, Ordering::Release);
            configure(hwnd);
            refresh(true);
        }
        WM_SHOWWINDOW if wp.0 != 0 => {
            configure(hwnd);
            refresh(true);
        }
        WM_DWMCOMPOSITIONCHANGED => {
            configure(hwnd);
            refresh(true);
        }
        n if n != 0 && n == *CHANGED => {
            let playback = CARD.lock().playback;
            if let Some(p) = playback.filter(|_| wp.0 != 0 || !ADDED.load(Ordering::Acquire)) {
                buttons(hwnd, p);
            }
            let _ = DwmInvalidateIconicBitmaps(hwnd);
            return LRESULT(0);
        }
        _ => (),
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

unsafe fn buttons(hwnd: HWND, p: Playback) {
    let Ok(bar) = CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
    else {
        return;
    };
    if bar.HrInit().is_err() {
        return;
    }
    let mut items = Vec::new();
    for (i, key) in PEEK.into_iter().enumerate() {
        let Some(mut buf) = FrameBuf::new(32, 32) else {
            break;
        };
        let pixels = buf.pixels();
        pixels.fill(0);
        let color = if key.highlighted(p) {
            COLORREF(0x48b9ff)
        } else {
            render::resolve_color(None)
        };
        key.paint(p, color, 32, |x, y, ink| {
            pixels[(y * 32 + x) as usize] = ink;
        });
        let mask = CreateBitmap(32, 32, 1, 1, Some([0u32; 32].as_ptr().cast()));
        let icon = CreateIconIndirect(&ICONINFO {
            fIcon: true.into(),
            hbmMask: mask,
            hbmColor: buf.bmp,
            ..Default::default()
        });
        let _ = DeleteObject(mask.into());
        let Ok(icon) = icon else { break };
        let mut tip = [0u16; 260];
        for (dst, src) in tip.iter_mut().take(259).zip(key.label(p).encode_utf16()) {
            *dst = src;
        }
        items.push(THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: i as u32 + 1,
            hIcon: icon,
            szTip: tip,
            dwFlags: THBF_ENABLED,
            ..Default::default()
        });
    }
    if items.len() == PEEK.len() {
        if ADDED.load(Ordering::Acquire) {
            if bar.ThumbBarUpdateButtons(hwnd, &items).is_err() {
                ADDED.store(false, Ordering::Release);
            }
        }
        if !ADDED.load(Ordering::Acquire) {
            // Explorer may already own the buttons after a hide/show cycle.
            let ok = bar
                .ThumbBarAddButtons(hwnd, &items)
                .or_else(|_| bar.ThumbBarUpdateButtons(hwnd, &items))
                .is_ok();
            ADDED.store(ok, Ordering::Release);
        }
    }
    for item in items {
        let _ = DestroyIcon(item.hIcon);
    }
}

// Use an opaque 32-bit DIB. Windows can request very narrow previews
// when several windows are grouped under the same taskbar button.
unsafe fn draw(card: &Card, width: i32, height: i32) -> Option<FrameBuf> {
    let w = width.min(height * 3);
    let h = height.min(w * 9 / 16);
    if w < 64 || h < 30 {
        return None;
    }
    let mut buf = FrameBuf::new(w, h)?;
    let unit = h.min(w / 2);
    let gap = (unit / 10).max(3);
    let side = unit * 55 / 100;
    let pixels = buf.pixels();
    for y in 0..h {
        for x in 0..w {
            let u = x - gap;
            let v = y - gap;
            let cover = (0..side).contains(&u) && (0..side).contains(&v);
            let dx = (side / 12 - u.min(side - 1 - u)).max(0);
            let dy = (side / 12 - v.min(side - 1 - v)).max(0);
            let inside = cover && dx * dx + dy * dy <= (side / 12).pow(2);
            let rgb = if let Some(img) = card.art.as_deref() {
                let sample = |a: i32, b: i32, size: i32| {
                    img.get_pixel(
                        a as u32 * img.width() / size as u32,
                        b as u32 * img.height() / size as u32,
                    )
                    .0
                };
                if inside {
                    sample(u, v, side)
                } else {
                    let [r, g, b] = sample(x, y + (w - h) / 2, w);
                    [14 + r / 7, 16 + g / 7, 22 + b / 7]
                }
            } else if inside {
                [55, 66, 80]
            } else {
                [22, 26, 34]
            };
            pixels[(y * w + x) as usize] = u32::from_be_bytes([255, rgb[0], rgb[1], rgb[2]]);
        }
    }
    SetBkMode(buf.dc, TRANSPARENT);
    let label = |text: &str, left: i32, mid: i32, size: i32, bold: bool, color: u32| {
        if text.is_empty() {
            return;
        }
        let size = size.max(7);
        let font = CreateFontW(
            -size,
            0,
            0,
            0,
            if bold { 650 } else { 400 },
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            w!("Microsoft YaHei UI"),
        );
        let prev = SelectObject(buf.dc, font.into());
        SetTextColor(buf.dc, COLORREF(color));
        let mut area = RECT {
            left,
            top: mid - size,
            right: w - gap,
            bottom: mid + size,
        };
        DrawTextW(
            buf.dc,
            &mut text.encode_utf16().collect::<Vec<_>>(),
            &mut area,
            DT_SINGLELINE | DT_END_ELLIPSIS | DT_VCENTER | DT_NOPREFIX,
        );
        SelectObject(buf.dc, prev);
        let _ = DeleteObject(font.into());
    };
    let x = gap * 2 + side;
    if card.art.is_none() {
        label(
            "♫",
            gap + side / 4,
            gap + side / 2,
            side / 2,
            true,
            0xffdec9,
        );
    }
    label(
        if card.title.is_empty() {
            "RustMusic"
        } else {
            &card.title
        },
        x,
        gap + side / 6,
        unit * 16 / 100,
        true,
        0xffffff,
    );
    label(
        &card.artist,
        x,
        gap + side / 2,
        unit * 12 / 100,
        false,
        0xeee9e3,
    );
    label(
        &card.album,
        x,
        gap + side * 5 / 6,
        unit * 11 / 100,
        false,
        0xc4b9b1,
    );
    if !card.line.is_empty() {
        let size = (unit * 13 / 100).max(7);
        let mid = h - gap - unit / 12;
        let font = CreateFontW(
            -size,
            0,
            0,
            0,
            650,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            0,
            w!("Microsoft YaHei UI"),
        );
        let prev = SelectObject(buf.dc, font.into());
        SetTextColor(buf.dc, COLORREF(0x87d6ff));
        let mut wide: Vec<u16> = card.line.encode_utf16().collect();
        let mut ext = SIZE::default();
        let _ = GetTextExtentPoint32W(buf.dc, &wide, &mut ext);
        let avail_w = (w - gap * 2).max(16);
        if ext.cx > avail_w {
            let travel = (ext.cx - avail_w) as f32;
            let progress = card.fill.unwrap_or(0) as f32 / 1000.0;
            let head_x = ext.cx as f32 * progress;
            let scroll_px = (head_x - avail_w as f32 * 0.42).clamp(0.0, travel).round() as i32;
            let saved_dc = SaveDC(buf.dc);
            let _ = IntersectClipRect(buf.dc, gap, mid - size, w - gap, mid + size);
            let mut area = RECT {
                left: gap - scroll_px,
                top: mid - size,
                right: gap - scroll_px + ext.cx + 8,
                bottom: mid + size,
            };
            DrawTextW(
                buf.dc,
                &mut wide,
                &mut area,
                DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_NOCLIP,
            );
            if saved_dc != 0 {
                let _ = RestoreDC(buf.dc, saved_dc);
            }
        } else {
            let mut area = RECT {
                left: gap,
                top: mid - size,
                right: w - gap,
                bottom: mid + size,
            };
            DrawTextW(
                buf.dc,
                &mut wide,
                &mut area,
                DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX,
            );
        }
        SelectObject(buf.dc, prev);
        let _ = DeleteObject(font.into());
    }
    for pixel in buf.pixels() {
        *pixel |= 0xff000000;
    }
    Some(buf)
}

// The settings page uses the very same renderer as Explorer. Do not send
// the cover path or the playback metadata to an unrelated window.
pub(crate) fn preview() -> Result<serde_json::Value, String> {
    use base64::Engine;
    use image::ImageEncoder;
    let card = CARD.lock().clone();
    let mut frame =
        unsafe { draw(&card, 360, 180) }.ok_or_else(|| "Thumbnail unavailable".to_string())?;
    let rgb: Vec<_> = frame
        .pixels()
        .iter()
        .flat_map(|p| {
            let [_, r, g, b] = p.to_be_bytes();
            [r, g, b]
        })
        .collect();
    let mut bytes = Vec::new();
    image::codecs::png::PngEncoder::new(&mut bytes)
        .write_image(&rgb, 360, 180, image::ExtendedColorType::Rgb8)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "image": format!("data:image/png;base64,{}",base64::engine::general_purpose::STANDARD.encode(bytes)),
        "buttons":ADDED.load(Ordering::Acquire),
        "requested":REQUESTED.load(Ordering::Acquire),
        "delivered":DELIVERED.load(Ordering::Acquire)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the Windows shell and creates a short-lived taskbar button"]
    fn explorer_registers_thumbnail_controls() {
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
        };
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            let hwnd = CreateWindowExW(
                WS_EX_APPWINDOW,
                w!("STATIC"),
                w!("RustMusic preview"),
                WS_OVERLAPPEDWINDOW,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                300,
                150,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            CARD.lock().playback = Some(SHARED.lock().playback);
            attach_hwnd(hwnd);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let start = std::time::Instant::now();
            let mut message = MSG::default();
            while !ADDED.load(Ordering::Acquire) && start.elapsed().as_secs() < 3 {
                while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&message);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let registered = ADDED.load(Ordering::Acquire);
            // Let the compositor request its own size. A synthetic message
            // without a matching DWM request cannot validate bitmap delivery.
            let dest = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("STATIC"),
                w!("RustMusic preview test"),
                WS_POPUP,
                0,
                0,
                200,
                100,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let _ = ShowWindow(dest, SW_SHOWNOACTIVATE);
            let thumb = DwmRegisterThumbnail(dest, hwnd).unwrap();
            DwmUpdateThumbnailProperties(
                thumb,
                &DWM_THUMBNAIL_PROPERTIES {
                    dwFlags: DWM_TNP_VISIBLE | DWM_TNP_RECTDESTINATION | DWM_TNP_OPACITY,
                    rcDestination: RECT {
                        left: 0,
                        top: 0,
                        right: 200,
                        bottom: 100,
                    },
                    opacity: 255,
                    fVisible: true.into(),
                    ..Default::default()
                },
            )
            .unwrap();
            let _ = DwmInvalidateIconicBitmaps(hwnd);
            let start = std::time::Instant::now();
            while !DELIVERED.load(Ordering::Acquire) && start.elapsed().as_secs() < 2 {
                while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&message);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let delivered = DELIVERED.load(Ordering::Acquire);
            let _ = DwmUnregisterThumbnail(thumb);
            let _ = DestroyWindow(dest);
            let _ = DestroyWindow(hwnd);
            CoUninitialize();
            assert!(registered);
            assert!(delivered, "DWM rejected the thumbnail");
            assert_eq!(WINDOW.load(Ordering::Acquire), 0);
        }
    }

    #[test]
    fn thumbnail_is_opaque_and_fits_dwm_bounds() {
        let card = Card {
            title: "冬夜电台".into(),
            artist: "RustMusic".into(),
            album: "Night Sessions".into(),
            line: "街角的灯又亮起来了".into(),
            art: Some(Arc::new(
                image::open(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../src/assets/skins/xmas-night-thumb.jpg"
                ))
                .unwrap()
                .resize_to_fill(224, 224, image::imageops::FilterType::Triangle)
                .into_rgb8(),
            )),
            ..Default::default()
        };
        unsafe {
            assert!(draw(&card, 0, 0).is_none());
            let mut buf = draw(&card, 360, 180).unwrap();
            let pixels = buf.pixels();
            assert_eq!(pixels.len(), 360 * 180);
            assert!(pixels.iter().all(|p| p >> 24 == 255));
            assert!(pixels.iter().any(|p| *p == 0xffffffff));
            if let Some(file) = std::env::var_os("RUSTMUSIC_THUMBNAIL_PREVIEW") {
                let rgb: Vec<u8> = pixels
                    .iter()
                    .flat_map(|p| {
                        let [_, r, g, b] = p.to_be_bytes();
                        [r, g, b]
                    })
                    .collect();
                image::save_buffer(file, &rgb, 360, 180, image::ColorType::Rgb8).unwrap();
            }
        }
    }
}
