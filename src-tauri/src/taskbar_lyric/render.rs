//! 任务栏歌词：DirectWrite/Direct2D 渲染与托盘锚定定位。

use super::transport::{Key, STRIP};
use super::*;
use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT, SIZE};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT,
};
use windows::Win32::Graphics::Direct2D::{Common::D2D_RECT_F, D2D1_ANTIALIAS_MODE_ALIASED};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Brush, ID2D1DCRenderTarget, ID2D1Factory, ID2D1SolidColorBrush,
    D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_RENDER_TARGET_USAGE_NONE,
    D2D1_TEXT_ANTIALIAS_MODE_DEFAULT,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteFactory2, IDWriteRenderingParams,
    IDWriteTextFormat, IDWriteTextLayout, DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL,
    DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_GRID_FIT_MODE_DEFAULT,
    DWRITE_PIXEL_GEOMETRY_FLAT, DWRITE_RENDERING_MODE_NATURAL, DWRITE_TEXT_METRICS,
    DWRITE_WORD_WRAPPING_NO_WRAP,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
    HGDIOBJ,
};
use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
use windows_numerics::Vector2;

/// DWrite/D2D 渲染上下文（渲染线程私有；COM 指针不跨线程使用）
struct RenderCtx {
    dwrite: IDWriteFactory,
    d2d: ID2D1Factory,
    params: IDWriteRenderingParams,
    rt: Option<ID2D1DCRenderTarget>,
    format: Option<(IDWriteTextFormat, i32)>,
    brush: Option<ID2D1SolidColorBrush>,
    brush_color: u32,
}

// COM 指针仅在渲染线程触碰
unsafe impl Send for RenderCtx {}

static CTX: Mutex<Option<RenderCtx>> = Mutex::new(None);

/// 初始化渲染上下文（mod 的 run 阶段调用）
pub(super) fn init() {
    unsafe {
        match init_ctx() {
            Ok(ctx) => *CTX.lock() = Some(ctx),
            Err(e) => eprintln!("[taskbar-lyric] 渲染上下文初始化失败: {e}"),
        }
    }
}
/// DWrite/D2D 工厂与默认渲染参数：保持 NATURAL 自然字形轮廓与细腻灰度抗锯齿，不加描边/阴影，字迹清秀干净。
unsafe fn init_ctx() -> windows::core::Result<RenderCtx> {
    let dwrite: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
    let d2d: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
    let f2: IDWriteFactory2 = dwrite.cast()?;
    let params = f2
        .CreateCustomRenderingParams(
            2.2,
            1.0,
            1.0,
            0.0,
            DWRITE_PIXEL_GEOMETRY_FLAT,
            DWRITE_RENDERING_MODE_NATURAL,
            DWRITE_GRID_FIT_MODE_DEFAULT,
        )?
        .cast::<IDWriteRenderingParams>()?;
    Ok(RenderCtx {
        dwrite,
        d2d,
        params,
        rt: None,
        format: None,
        brush: None,
        brush_color: 0,
    })
}

#[derive(PartialEq)]
struct RenderedKey {
    rect: (i32, i32, i32, i32),
    unsung: COLORREF,
    sung: COLORREF,
    dark_taskbar: bool,
    align: Align,
    text: String,
    fill: Option<u16>,
    marquee_tick: u32,
    controls: Option<(Key, Playback)>,
}
static LAST: std::sync::LazyLock<Mutex<std::collections::HashMap<isize, RenderedKey>>> =
    std::sync::LazyLock::new(Default::default);
static OVERFLOW_HWNDS: std::sync::LazyLock<Mutex<std::collections::HashSet<isize>>> =
    std::sync::LazyLock::new(Default::default);
pub(super) fn forget_hwnd(hwnd: isize) {
    LAST.lock().remove(&hwnd);
    OVERFLOW_HWNDS.lock().remove(&hwnd);
}

/// 超宽有时间轴歌词横向跟随偏移：前段固定左起阅读，唱过视口 42% 后匀速平移至行尾
#[inline]
fn synced_scroll_offset(text_w: f32, max_w: f32, fill: u16) -> f32 {
    let travel = (text_w - max_w).max(0.0);
    if travel <= 0.5 {
        return 0.0;
    }
    let head_x = text_w * (fill as f32 / 1000.0);
    (head_x - max_w * 0.42).clamp(0.0, travel)
}

/// 无时间轴超宽文本（如超长歌名或纯文本歌词）往返平滑滚动偏移：首尾各停顿阅读，匀速平滑横移
fn ping_pong_scroll(travel: f32, elapsed_ms: u64) -> f32 {
    if travel <= 0.5 {
        return 0.0;
    }
    const HOLD_START_MS: u64 = 1200;
    const HOLD_END_MS: u64 = 1400;
    let pan_ms = ((travel / 38.0) * 1000.0).round().max(1200.0) as u64;
    let back_ms = (pan_ms / 2).max(650);
    let cycle = HOLD_START_MS + pan_ms + HOLD_END_MS + back_ms;
    let t = elapsed_ms % cycle;
    if t < HOLD_START_MS {
        0.0
    } else if t < HOLD_START_MS + pan_ms {
        let p = (t - HOLD_START_MS) as f32 / pan_ms as f32;
        travel * p
    } else if t < HOLD_START_MS + pan_ms + HOLD_END_MS {
        travel
    } else {
        let p = (t - HOLD_START_MS - pan_ms - HOLD_END_MS) as f32 / back_ms as f32;
        let smooth = p * p * (3.0 - 2.0 * p);
        travel * (1.0 - smooth)
    }
}

pub(super) unsafe fn render_line(hwnd: HWND, tray: HWND, state: &Shared) -> (bool, bool) {
    let mut rect = RECT::default();
    if GetWindowRect(tray, &mut rect).is_err() {
        return (false, false);
    }
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    let thickness = width.min(height);
    let unit = thickness.clamp(32, 96);
    let (hover, centre) = input::view(hwnd, tray, width.max(height));
    let Some((start, len)) = zone::place(tray, rect, unit, centre).filter(|_| thickness >= 16)
    else {
        let _ = ShowWindow(hwnd, SW_HIDE);
        return (false, false);
    };
    let cross = scale(unit, 36).min(thickness);
    let inset = (thickness - cross) / 2;
    let vertical = height > width;
    let (x, y, w, h) = if vertical {
        (inset, start, cross, len)
    } else {
        (start, inset, len, cross)
    };
    let id = hwnd.0 as isize;
    let prev_overflow = OVERFLOW_HWNDS.lock().contains(&id);
    let dark_taskbar = default_color().0 & 255 > 128;
    let unsung = state.unsung;
    let sung = state.sung;
    let marquee_tick = if hover.is_none() && state.fill.is_none() && prev_overflow {
        (state.line_elapsed_ms / 33) as u32
    } else {
        0
    };
    let key = RenderedKey {
        rect: (x, y, w, h),
        unsung,
        sung,
        dark_taskbar,
        align: state.align,
        text: if hover.is_some() {
            String::new()
        } else {
            state.text.clone()
        },
        fill: state.fill.filter(|_| hover.is_none()),
        marquee_tick,
        controls: hover.map(|k| (k, state.playback)),
    };
    let want_anim = |is_overflow: bool| -> bool {
        hover.is_none() && is_overflow && (state.fill.is_none() || state.playback.playing)
    };
    if LAST.lock().get(&id) == Some(&key) && IsWindowVisible(hwnd).as_bool() {
        raise_lyric(hwnd);
        return (true, want_anim(prev_overflow));
    }
    let Some(mut buf) = FrameBuf::new(
        if hover.is_some() { w } else { len },
        if hover.is_some() { h } else { cross },
    ) else {
        return (false, false);
    };
    let icon_base = if dark_taskbar {
        COLORREF(0xf4f4f6)
    } else {
        COLORREF(0x22252a)
    };
    let icon_accent = if !dark_taskbar && color_luma(sung) > 215 {
        COLORREF(0xd97706)
    } else {
        sung
    };
    let mut is_overflow = prev_overflow;
    if let Some((hot, p)) = key.controls {
        paint_controls(
            buf.pixels(),
            w,
            h,
            len,
            cross,
            unit,
            vertical,
            dark_taskbar,
            icon_base,
            icon_accent,
            hot,
            p,
        );
    } else {
        let mut guard = CTX.lock();
        let Some(ctx) = guard.as_mut() else {
            return (false, false);
        };
        let Some(format) = ensure_format(ctx, scale(unit, 17)) else {
            return (false, false);
        };
        let text = if key.text.is_empty() {
            "RustMusic"
        } else {
            &key.text
        };
        let wide: Vec<u16> = text.encode_utf16().collect();
        let pad = scale(unit, 3).max(2) as f32;
        let max_w = (len as f32 - pad * 2.0).max(16.0);
        let Some((layout, text_w, line_h)) = measure_single_line(ctx, &format, &wide, cross as f32)
        else {
            return (false, false);
        };
        let Some(rt) = ensure_rt(ctx, buf.dc, len, cross) else {
            return (false, false);
        };
        let Some(brush) = ensure_brush(ctx, &rt, unsung) else {
            return (false, false);
        };
        let Ok(base) = brush.cast::<ID2D1Brush>() else {
            return (false, false);
        };
        let travel = (text_w - max_w).max(0.0);
        is_overflow = travel > 0.5;
        if is_overflow {
            OVERFLOW_HWNDS.lock().insert(id);
        } else {
            OVERFLOW_HWNDS.lock().remove(&id);
        }
        let origin_x = if is_overflow {
            let scroll_x = match key.fill {
                Some(f) => synced_scroll_offset(text_w, max_w, f),
                None => ping_pong_scroll(travel, state.line_elapsed_ms),
            };
            let raw_x = pad - scroll_x;
            if scroll_x <= 0.05 || (travel - scroll_x) <= 0.05 {
                raw_x.round()
            } else {
                raw_x
            }
        } else {
            (match key.align {
                Align::Left => pad,
                Align::Center => (len as f32 - text_w) * 0.5,
                Align::Right => (len as f32 - pad - text_w).max(pad),
            })
            .round()
        };
        let origin = Vector2 {
            X: origin_x,
            Y: ((cross as f32 - line_h) * 0.5).round(),
        };
        let vis_left = if is_overflow { pad } else { 0.0 };
        let vis_right = if is_overflow {
            (len as f32 - pad).max(vis_left)
        } else {
            len as f32
        };
        rt.BeginDraw();
        rt.Clear(Some(&D2D1_COLOR_F {
            a: 1. / 255.,
            ..Default::default()
        }));
        if let Some(fill) = key.fill {
            let split = (origin.X + text_w * fill as f32 / 1000.).clamp(vis_left, vis_right);
            if split > vis_left {
                let left_clip = D2D_RECT_F {
                    left: vis_left,
                    top: 0.,
                    right: split,
                    bottom: cross as f32,
                };
                rt.PushAxisAlignedClip(&left_clip, D2D1_ANTIALIAS_MODE_ALIASED);
                let old = brush.GetColor();
                brush.SetColor(&D2D1_COLOR_F {
                    r: (sung.0 & 255) as f32 / 255.,
                    g: ((sung.0 >> 8) & 255) as f32 / 255.,
                    b: ((sung.0 >> 16) & 255) as f32 / 255.,
                    a: 1.,
                });
                rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
                brush.SetColor(&old);
                rt.PopAxisAlignedClip();
            }
            if split < vis_right {
                let right_clip = D2D_RECT_F {
                    left: split,
                    top: 0.,
                    right: vis_right,
                    bottom: cross as f32,
                };
                rt.PushAxisAlignedClip(&right_clip, D2D1_ANTIALIAS_MODE_ALIASED);
                rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
                rt.PopAxisAlignedClip();
            }
        } else if is_overflow {
            let clip = D2D_RECT_F {
                left: vis_left,
                top: 0.,
                right: vis_right,
                bottom: cross as f32,
            };
            rt.PushAxisAlignedClip(&clip, D2D1_ANTIALIAS_MODE_ALIASED);
            rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
            rt.PopAxisAlignedClip();
        } else {
            rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
        }
        if rt.EndDraw(None, None).is_err() {
            ctx.rt = None;
            ctx.brush = None;
            return (false, false);
        }
        if vertical {
            let Some(mut rotated) = FrameBuf::new(cross, len) else {
                return (false, false);
            };
            let src = buf.pixels();
            let dest = rotated.pixels();
            for a in 0..len {
                for b in 0..cross {
                    dest[(a * cross + cross - 1 - b) as usize] = src[(b * len + a) as usize];
                }
            }
            buf = rotated;
        }
    }
    let pos = POINT { x, y };
    let size = SIZE { cx: w, cy: h };
    let src = POINT { x: 0, y: 0 };
    let screen_dc = GetDC(Some(tray));
    let blend = windows::Win32::Graphics::Gdi::BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let res = UpdateLayeredWindow(
        hwnd,
        Some(screen_dc),
        Some(&pos),
        Some(&size),
        Some(buf.dc),
        Some(&src),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    );
    let _ = ReleaseDC(Some(tray), screen_dc);
    if res.is_err() {
        return (false, false);
    }
    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    raise_lyric(hwnd);
    LAST.lock().insert(id, key);
    (IsWindowVisible(hwnd).as_bool(), want_anim(is_overflow))
}

unsafe fn raise_lyric(hwnd: HWND) {
    let _ = SetWindowPos(
        hwnd,
        Some(HWND_TOP),
        0,
        0,
        0,
        0,
        SET_WINDOW_POS_FLAGS(SWP_NOACTIVATE.0 | SWP_NOMOVE.0 | SWP_NOSIZE.0),
    );
}

pub(super) fn scale(taskbar_h: i32, v: i32) -> i32 {
    (v as f32 * taskbar_h as f32 / 48.0).round() as i32
}

/// 字体格式缓存：任务栏高度（近似 DPI）变化时重建
unsafe fn ensure_format(ctx: &mut RenderCtx, font_px: i32) -> Option<IDWriteTextFormat> {
    if let Some((f, px)) = &ctx.format {
        if *px == font_px {
            return Some(f.clone());
        }
    }
    let f = ctx
        .dwrite
        .CreateTextFormat(
            w!("Microsoft YaHei UI"),
            None,
            DWRITE_FONT_WEIGHT_NORMAL,
            DWRITE_FONT_STYLE_NORMAL,
            DWRITE_FONT_STRETCH_NORMAL,
            font_px as f32,
            w!(""),
        )
        .ok()?;
    // 禁止 DirectWrite 自动折行：超宽长歌词严格单行截断并补省略号，防止双行高度把任务栏撑裁
    let _ = f.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    ctx.format = Some((f.clone(), font_px));
    Some(f)
}

/// DC 渲染目标缓存：每帧重新 BindDC（DIB 尺寸随文本变化）
unsafe fn ensure_rt(ctx: &mut RenderCtx, dc: HDC, w: i32, h: i32) -> Option<ID2D1DCRenderTarget> {
    if ctx.rt.is_none() {
        let props = D2D1_RENDER_TARGET_PROPERTIES {
            r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
            },
            dpiX: 96.0, // DIP == 物理像素
            dpiY: 96.0,
            usage: D2D1_RENDER_TARGET_USAGE_NONE,
            minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
        };
        match ctx.d2d.CreateDCRenderTarget(&props) {
            Ok(rt) => {
                unsafe { rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_DEFAULT) };
                unsafe { rt.SetTextRenderingParams(Some(&ctx.params)) };
                ctx.rt = Some(rt);
            }
            Err(e) => {
                eprintln!("[taskbar-lyric] 创建 D2D 渲染目标失败: {e}");
                return None;
            }
        }
    }
    let rt = ctx.rt.as_ref()?;
    let rect = RECT {
        left: 0,
        top: 0,
        right: w,
        bottom: h,
    };
    if rt.BindDC(dc, &rect).is_err() {
        ctx.rt = None;
        ctx.brush = None;
        return None;
    }
    Some(rt.clone())
}

/// 画刷缓存：颜色变化时重建
unsafe fn ensure_brush(
    ctx: &mut RenderCtx,
    rt: &ID2D1DCRenderTarget,
    color: COLORREF,
) -> Option<ID2D1SolidColorBrush> {
    if ctx.brush.is_none() || ctx.brush_color != color.0 {
        let c = D2D1_COLOR_F {
            r: (color.0 & 0xFF) as f32 / 255.0,
            g: ((color.0 >> 8) & 0xFF) as f32 / 255.0,
            b: ((color.0 >> 16) & 0xFF) as f32 / 255.0,
            a: 1.0,
        };
        match rt.CreateSolidColorBrush(&c, None) {
            Ok(b) => {
                ctx.brush = Some(b.clone());
                ctx.brush_color = color.0;
                return Some(b);
            }
            Err(e) => {
                eprintln!("[taskbar-lyric] 创建画刷失败: {e}");
                return None;
            }
        }
    }
    ctx.brush.clone()
}

/// 测量完整单行文本布局（不截断、不加省略号，超宽时由上层按播放进度/跑马灯平滑横向滚动）
unsafe fn measure_single_line(
    ctx: &RenderCtx,
    format: &IDWriteTextFormat,
    text: &[u16],
    max_h: f32,
) -> Option<(IDWriteTextLayout, f32, f32)> {
    let layout = ctx
        .dwrite
        .CreateTextLayout(text, format, 32768.0, max_h)
        .ok()?;
    let mut m = DWRITE_TEXT_METRICS::default();
    layout.GetMetrics(&mut m).ok()?;
    Some((
        layout,
        m.widthIncludingTrailingWhitespace.max(m.width),
        m.height,
    ))
}

/// 解析 CSS 颜色（"#rgb" / "#rrggbb" / "#rrggbbaa" / "rgb(...)" / "rgba(...)"）
pub(super) fn parse_color(raw: &str) -> Option<COLORREF> {
    let c = raw.trim();
    if c.is_empty() {
        return None;
    }
    if let Some(inner) = c
        .strip_prefix("rgba(")
        .or_else(|| c.strip_prefix("rgb("))
        .and_then(|s| s.strip_suffix(')'))
    {
        let mut parts = inner.split(',').map(|p| p.trim().parse::<f32>().ok());
        let r = parts.next()??.round().clamp(0.0, 255.0) as u32;
        let g = parts.next()??.round().clamp(0.0, 255.0) as u32;
        let b = parts.next()??.round().clamp(0.0, 255.0) as u32;
        return Some(COLORREF(r | (g << 8) | (b << 16)));
    }
    let hex = c.strip_prefix('#').unwrap_or(c);
    if !matches!(hex.len(), 3 | 6 | 8) || !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return None;
    }
    let v = u32::from_str_radix(hex, 16).ok()?;
    Some(COLORREF(match hex.len() {
        3 => {
            let (r, g, b) = ((v >> 8) & 0xF, (v >> 4) & 0xF, v & 0xF);
            (r * 17) | ((g * 17) << 8) | ((b * 17) << 16)
        }
        6 => ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF),
        _ => {
            let v = v >> 8;
            ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF)
        }
    }))
}

/// 解析颜色；空/非法 → 默认色（随任务栏深浅）
pub(super) fn resolve_color(color: Option<&str>) -> COLORREF {
    color.and_then(parse_color).unwrap_or_else(default_color)
}

#[inline]
fn color_luma(c: COLORREF) -> u32 {
    let r = c.0 & 0xFF;
    let g = (c.0 >> 8) & 0xFF;
    let b = (c.0 >> 16) & 0xFF;
    (r * 299 + g * 587 + b * 114) / 1000
}

/// 默认文字色：读系统主题（任务栏跟随系统深浅色），浅色 → 深字，深色 → 白字。
/// 带 5s 缓存避免每次定时心跳都查注册表，同时切系统深浅色后几秒内自动跟随。
fn default_color() -> COLORREF {
    use std::time::{Duration, Instant};
    static THEME_CACHE: Mutex<Option<(Instant, COLORREF)>> = Mutex::new(None);
    {
        let cache = THEME_CACHE.lock();
        if let Some((at, color)) = *cache {
            if at.elapsed() < Duration::from_secs(5) {
                return color;
            }
        }
    }
    let mut light: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let light_theme = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut light as *mut u32 as *mut _),
            Some(&mut size),
        )
        .is_ok()
    };
    let color = COLORREF(if light_theme && light != 0 {
        0x000000
    } else {
        0xFFFFFF
    });
    *THEME_CACHE.lock() = Some((Instant::now(), color));
    color
}

/// 渲染缓冲：内存 DC + 32bpp top-down DIB，drop 时释放全部 GDI 资源。
/// 像素由 DirectWrite/D2D 以预乘 ARGB 写入，与 ULW 的合成语义一致
pub(super) struct FrameBuf {
    pub dc: HDC,
    pub bmp: HBITMAP,
    data: *mut u32,
    len: usize,
    old: HGDIOBJ,
}

impl FrameBuf {
    pub fn pixels(&mut self) -> &mut [u32] {
        // The DIB owns its storage until Drop. Flush queued GDI writes
        // before borrowing the selected bitmap on this same thread.
        unsafe {
            let _ = windows::Win32::Graphics::Gdi::GdiFlush();
            std::slice::from_raw_parts_mut(self.data, self.len)
        }
    }
    pub unsafe fn new(w: i32, h: i32) -> Option<Self> {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return None;
        }
        let mut bi = BITMAPINFO::default();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = w;
        bi.bmiHeader.biHeight = -h; // top-down
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB.0;
        let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
        let bmp = match CreateDIBSection(Some(dc), &bi, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("[taskbar-lyric] CreateDIBSection 失败: {e}");
                let _ = DeleteDC(dc);
                return None;
            }
        };
        let old = SelectObject(dc, HGDIOBJ(bmp.0));
        Some(Self {
            dc,
            bmp,
            old,
            data: bits.cast(),
            len: (w * h) as usize,
        })
    }
}

impl Drop for FrameBuf {
    fn drop(&mut self) {
        unsafe {
            let _ = SelectObject(self.dc, self.old);
            let _ = DeleteObject(HGDIOBJ(self.bmp.0));
            let _ = DeleteDC(self.dc);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_controls(
    pixels: &mut [u32],
    w: i32,
    h: i32,
    len: i32,
    cross: i32,
    unit: i32,
    vertical: bool,
    dark_taskbar: bool,
    color: COLORREF,
    accent: COLORREF,
    hot: Key,
    p: Playback,
) {
    // Nonzero alpha keeps the entire layered window hit-testable.
    pixels.fill(0x01000000);
    if w < 8 || h < 8 {
        return;
    }

    let (chrome_rgb, pill_fill_a, pill_border_a, hot_fill_a, hot_border_a, sep_a) = if dark_taskbar
    {
        ([255, 255, 255], 16, 30, 28, 38, 30)
    } else {
        ([18, 22, 30], 12, 24, 20, 30, 24)
    };

    // Subtle Windows 11 Fluent glass capsule framing the control strip.
    let pill_r = (scale(unit, 8) as f32)
        .min((w.min(h) as f32 - 3.0) * 0.5)
        .max(3.0);
    paint_rounded_rect(
        pixels,
        w,
        h,
        [w as f32 * 0.5, h as f32 * 0.5],
        [w as f32 * 0.5 - 1.0, h as f32 * 0.5 - 1.5],
        pill_r,
        chrome_rgb,
        pill_fill_a,
        pill_border_a,
    );

    let count = STRIP.len() as i32;
    // Quiet hairline divider separating the drag grip from playback controls.
    let sep_pos = len / count;
    let sep_len = scale(unit, 14).clamp(6, (cross - 10).max(6));
    let sep_start = (cross - sep_len) / 2;
    let sep_ink = premul_rgba(chrome_rgb, sep_a);
    for k in 0..sep_len {
        let (sx, sy) = if vertical {
            (sep_start + k, sep_pos)
        } else {
            (sep_pos, sep_start + k)
        };
        if sx >= 0 && sx < w && sy >= 0 && sy < h {
            blend_over(&mut pixels[(sy * w + sx) as usize], sep_ink);
        }
    }

    let slot = len / count;
    let base_size = (slot - 4).min(scale(unit, 19)).min(cross - 4).max(12);
    let play_size = (base_size + scale(unit, 2))
        .min(slot - 2)
        .min(cross - 2)
        .max(base_size);

    for (idx, button) in STRIP.into_iter().enumerate() {
        let mid = (2 * idx as i32 + 1) * len / (2 * count);
        let (cx, cy) = if vertical {
            (cross / 2, mid)
        } else {
            (mid, cross / 2)
        };
        let is_hot = button == hot;
        let is_active = button.highlighted(p);
        let size = if button == Key::Toggle {
            play_size
        } else {
            base_size
        };

        if is_hot {
            let along_half = ((slot as f32) * 0.5 - 2.0)
                .min(size as f32 * 0.5 + scale(unit, 6) as f32)
                .max(size as f32 * 0.5);
            let across_half = ((cross as f32) * 0.5 - 3.0)
                .min(size as f32 * 0.5 + scale(unit, 5) as f32)
                .max(size as f32 * 0.5);
            let half = if vertical {
                [across_half, along_half]
            } else {
                [along_half, across_half]
            };
            let hr = (scale(unit, 6) as f32).min(half[0].min(half[1]));
            paint_rounded_rect(
                pixels,
                w,
                h,
                [cx as f32, cy as f32],
                half,
                hr,
                chrome_rgb,
                hot_fill_a,
                hot_border_a,
            );
        }

        let tint = if is_hot || is_active { accent } else { color };
        let opacity: u32 = if is_hot || is_active {
            255
        } else if button == Key::Grip {
            148
        } else if button == Key::Toggle {
            246
        } else {
            224
        };
        let ox = cx - size / 2;
        let oy = cy - size / 2;
        button.paint(p, tint, size, |a, b, argb| {
            let px = ox + a;
            let py = oy + b;
            if px >= 0 && px < w && py >= 0 && py < h {
                blend_over(
                    &mut pixels[(py * w + px) as usize],
                    scale_premul(argb, opacity),
                );
            }
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_rounded_rect(
    pixels: &mut [u32],
    w: i32,
    h: i32,
    center: [f32; 2],
    half: [f32; 2],
    radius: f32,
    rgb: [u8; 3],
    fill_alpha: u8,
    border_alpha: u8,
) {
    if half[0] <= 0.5 || half[1] <= 0.5 {
        return;
    }
    let r = radius.clamp(0.0, half[0].min(half[1]));
    let x0 = ((center[0] - half[0] - 1.5).floor() as i32).max(0);
    let x1 = ((center[0] + half[0] + 1.5).ceil() as i32).min(w);
    let y0 = ((center[1] - half[1] - 1.5).floor() as i32).max(0);
    let y1 = ((center[1] + half[1] + 1.5).ceil() as i32).min(h);
    for py in y0..y1 {
        for px in x0..x1 {
            let qx = (px as f32 + 0.5 - center[0]).abs() - (half[0] - r);
            let qy = (py as f32 + 0.5 - center[1]).abs() - (half[1] - r);
            let sd = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r;
            if sd >= 0.5 {
                continue;
            }
            let outer_cov = (0.5 - sd).clamp(0.0, 1.0);
            let inner_cov = (0.5 - (sd + 1.0)).clamp(0.0, 1.0);
            let border_cov = (outer_cov - inner_cov).max(0.0);
            let a = (inner_cov * fill_alpha as f32 + border_cov * border_alpha as f32 + 0.5) as u8;
            if a > 0 {
                blend_over(&mut pixels[(py * w + px) as usize], premul_rgba(rgb, a));
            }
        }
    }
}

#[inline]
fn premul_rgba([r, g, b]: [u8; 3], a: u8) -> u32 {
    let aa = a as u32;
    let pm = |v: u8| ((v as u32 * aa + 127) / 255) as u8;
    u32::from_be_bytes([a, pm(r), pm(g), pm(b)])
}

#[inline]
fn scale_premul(argb: u32, opacity: u32) -> u32 {
    if opacity >= 255 {
        return argb;
    }
    let [a, r, g, b] = argb.to_be_bytes();
    let sc = |v: u8| ((v as u32 * opacity + 127) / 255) as u8;
    u32::from_be_bytes([sc(a), sc(r), sc(g), sc(b)])
}

#[inline]
fn blend_over(dst: &mut u32, src: u32) {
    let sa = src >> 24;
    if sa == 0 {
        return;
    }
    if sa >= 255 {
        *dst = src;
        return;
    }
    let inv = 255 - sa;
    let d = *dst;
    let a = sa + (((d >> 24) * inv + 127) / 255);
    let r = ((src >> 16) & 0xff) + ((((d >> 16) & 0xff) * inv + 127) / 255);
    let g = ((src >> 8) & 0xff) + ((((d >> 8) & 0xff) * inv + 127) / 255);
    let b = (src & 0xff) + (((d & 0xff) * inv + 127) / 255);
    *dst = (a.min(255) << 24) | (r.min(255) << 16) | (g.min(255) << 8) | b.min(255);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Lang;

    #[test]
    fn parse_color_supports_desktop_lyrics_hex_and_rgba() {
        assert_eq!(parse_color("#ffc45e"), Some(COLORREF(0x5ec4ff)));
        assert_eq!(parse_color("#fff"), Some(COLORREF(0xffffff)));
        assert_eq!(
            parse_color("rgba(255,255,255,0.9)"),
            Some(COLORREF(0xffffff))
        );
        assert_eq!(
            parse_color("rgba(230, 168, 82, 0.8)"),
            Some(COLORREF(230 | (168 << 8) | (82 << 16)))
        );
        assert_eq!(parse_color(""), None);
        assert_eq!(parse_color("invalid"), None);
    }

    #[test]
    fn text_renders_crisply_across_taskbar_themes() {
        unsafe {
            let mut ctx = init_ctx().unwrap();
            let format = ensure_format(&mut ctx, 17).unwrap();
            let wide: Vec<u16> = "用尽伤人的话去说".encode_utf16().collect();
            let (len, cross) = (240i32, 36i32);
            let (layout, text_w, line_h) =
                measure_single_line(&ctx, &format, &wide, cross as f32).unwrap();
            assert!(text_w > 40.0 && line_h > 10.0);

            // 超长歌词不截断为省略号，随进度从头平滑滚至行尾
            let long_wide: Vec<u16> = "这是一句超出任务栏展示区域的超长歌词应当平滑滚动而非省略号"
                .encode_utf16()
                .collect();
            let (_, long_w, _) =
                measure_single_line(&ctx, &format, &long_wide, cross as f32).unwrap();
            let max_w = (len - 6) as f32;
            assert!(long_w > max_w + 80.0);
            assert_eq!(synced_scroll_offset(long_w, max_w, 0), 0.0);
            let mid_scroll = synced_scroll_offset(long_w, max_w, 550);
            assert!(mid_scroll > 0.0 && mid_scroll < long_w - max_w);
            assert!((synced_scroll_offset(long_w, max_w, 1000) - (long_w - max_w)).abs() < 0.01);
            assert_eq!(ping_pong_scroll(long_w - max_w, 200), 0.0);
            assert!(ping_pong_scroll(long_w - max_w, 2200) > 10.0);

            if let Some(path) = std::env::var_os("RUSTMUSIC_TEXT_PREVIEW") {
                let (cw, ch) = (540i32, 192i32);
                let mut canvas = vec![0u32; (cw * ch) as usize];
                let samples = [
                    // (bg_argb, dark_taskbar, raw_sung, raw_unsung, y_offset)
                    (0xFFE5EDE5u32, false, "#ffc45e", "#e032d2", 14i32),
                    (0xFFCDE2C8u32, false, "#ffc45e", "rgba(255,255,255,0.9)", 76),
                    (0xFF1C1F24u32, true, "#ffc45e", "#e032d2", 138),
                ];
                for &(bg, _, _, _, oy) in &samples {
                    for y in (oy - 14)..(oy + 48) {
                        for x in 0..cw {
                            canvas[(y * cw + x) as usize] = bg;
                        }
                    }
                }
                for &(_, dark, raw_sung, raw_unsung, oy) in &samples {
                    let sung = parse_color(raw_sung).unwrap();
                    let unsung = parse_color(raw_unsung).unwrap();
                    let mut buf = FrameBuf::new(len, cross).unwrap();
                    let rt = ensure_rt(&mut ctx, buf.dc, len, cross).unwrap();
                    let brush = ensure_brush(&mut ctx, &rt, unsung).unwrap();
                    let base: ID2D1Brush = brush.cast().unwrap();
                    let origin = Vector2 {
                        X: ((len as f32 - text_w) * 0.5).round(),
                        Y: ((cross as f32 - line_h) * 0.5).round(),
                    };
                    let split = origin.X + text_w * 0.75;
                    rt.BeginDraw();
                    rt.Clear(Some(&D2D1_COLOR_F {
                        a: 1. / 255.,
                        ..Default::default()
                    }));
                    rt.PushAxisAlignedClip(
                        &D2D_RECT_F {
                            left: 0.,
                            top: 0.,
                            right: split,
                            bottom: cross as f32,
                        },
                        D2D1_ANTIALIAS_MODE_ALIASED,
                    );
                    brush.SetColor(&D2D1_COLOR_F {
                        r: (sung.0 & 255) as f32 / 255.,
                        g: ((sung.0 >> 8) & 255) as f32 / 255.,
                        b: ((sung.0 >> 16) & 255) as f32 / 255.,
                        a: 1.,
                    });
                    rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
                    rt.PopAxisAlignedClip();
                    rt.PushAxisAlignedClip(
                        &D2D_RECT_F {
                            left: split,
                            top: 0.,
                            right: len as f32,
                            bottom: cross as f32,
                        },
                        D2D1_ANTIALIAS_MODE_ALIASED,
                    );
                    brush.SetColor(&D2D1_COLOR_F {
                        r: (unsung.0 & 255) as f32 / 255.,
                        g: ((unsung.0 >> 8) & 255) as f32 / 255.,
                        b: ((unsung.0 >> 16) & 255) as f32 / 255.,
                        a: 1.,
                    });
                    rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
                    rt.PopAxisAlignedClip();
                    rt.EndDraw(None, None).unwrap();
                    ctx.brush = None;
                    let _ = dark;
                    let src = buf.pixels();
                    for y in 0..cross {
                        for x in 0..len {
                            blend_over(
                                &mut canvas[((oy + y) * cw + 12 + x) as usize],
                                src[(y * len + x) as usize],
                            );
                        }
                    }
                    let zx0 = (origin.X as i32 + (text_w * 0.35) as i32).max(0);
                    for zy in 0..24 {
                        let sy = (origin.Y as i32 - 2 + zy).clamp(0, cross - 1);
                        for zx in 0..120 {
                            let sx = (zx0 + zx).clamp(0, len - 1);
                            let px = src[(sy * len + sx) as usize];
                            for dy in 0..2 {
                                for dx in 0..2 {
                                    let tx = 276 + zx * 2 + dx;
                                    let ty = oy - 6 + zy * 2 + dy;
                                    if tx < cw && ty >= 0 && ty < ch {
                                        blend_over(&mut canvas[(ty * cw + tx) as usize], px);
                                    }
                                }
                            }
                        }
                    }
                }
                let rgb: Vec<u8> = canvas
                    .iter()
                    .flat_map(|px| {
                        let [_, r, g, b] = px.to_be_bytes();
                        [r, g, b]
                    })
                    .collect();
                image::save_buffer(path, &rgb, cw as u32, ch as u32, image::ColorType::Rgb8)
                    .unwrap();
            }
        }
    }

    #[test]
    fn controls_strip_and_glyphs_composite_without_premul_overflow() {
        let p = Playback {
            mode: Mode::One,
            playing: true,
            desktop: true,
            locked: false,
            lang: Lang::Zh,
        };
        let (w, h) = (296, 36);
        let mut pixels = vec![0u32; (w * h) as usize];
        paint_controls(
            &mut pixels,
            w,
            h,
            w,
            h,
            48,
            false,
            true,
            COLORREF(0xFFFFFF),
            COLORREF(0x68cbff),
            Key::Toggle,
            p,
        );
        // Every pixel stays hit-testable (alpha >= 1) and strictly satisfies premultiplied R,G,B <= A.
        assert!(pixels.iter().all(|px| {
            let [a, r, g, b] = px.to_be_bytes();
            a >= 1 && r <= a && g <= a && b <= a
        }));

        if let Some(path) = std::env::var_os("RUSTMUSIC_ICON_PREVIEW") {
            let (sw, sh) = (980i32, 520i32);
            let mut canvas = vec![0xFF171A20u32; (sw * sh) as usize];
            // Top half dark surface, bottom strip light surface.
            for y in 360..sh {
                for x in 0..sw {
                    canvas[(y * sw + x) as usize] = 0xFFEFF2F6;
                }
            }
            let base_p = Playback {
                mode: Mode::Linear,
                playing: false,
                desktop: false,
                locked: false,
                lang: Lang::Zh,
            };
            let variants: [(Key, Playback); 15] = [
                (Key::Grip, base_p),
                (Key::Back, base_p),
                (Key::Toggle, base_p),
                (
                    Key::Toggle,
                    Playback {
                        playing: true,
                        ..base_p
                    },
                ),
                (Key::Forward, base_p),
                (Key::Cycle, base_p),
                (
                    Key::Cycle,
                    Playback {
                        mode: Mode::All,
                        ..base_p
                    },
                ),
                (
                    Key::Cycle,
                    Playback {
                        mode: Mode::One,
                        ..base_p
                    },
                ),
                (
                    Key::Cycle,
                    Playback {
                        mode: Mode::Shuffle,
                        ..base_p
                    },
                ),
                (Key::Volume, base_p),
                (Key::Queue, base_p),
                (Key::Detach, base_p),
                (Key::Show, base_p),
                (Key::Lyrics, base_p),
                (
                    Key::Lyrics,
                    Playback {
                        desktop: true,
                        locked: true,
                        ..base_p
                    },
                ),
            ];
            for (row, &(size, oy)) in [(16i32, 22i32), (20, 58), (26, 100), (32, 148), (52, 206)]
                .iter()
                .enumerate()
            {
                let tint = if row == 1 {
                    COLORREF(0x68cbff)
                } else {
                    COLORREF(0xF5F5F5)
                };
                for (col, &(k, vp)) in variants.iter().enumerate() {
                    let ox = 24 + col as i32 * 62 + (52 - size) / 2;
                    k.paint(vp, tint, size, |x, y, ink| {
                        blend_over(&mut canvas[((oy + y) * sw + ox + x) as usize], ink);
                    });
                }
            }
            // Dark taskbar realistic strips (296×36).
            let mut strip = vec![0u32; 296 * 36];
            paint_controls(
                &mut strip,
                296,
                36,
                296,
                36,
                48,
                false,
                true,
                COLORREF(0xFFFFFF),
                COLORREF(0x68cbff),
                Key::Toggle,
                Playback {
                    mode: Mode::Shuffle,
                    playing: true,
                    ..base_p
                },
            );
            for y in 0..36 {
                for x in 0..296 {
                    blend_over(
                        &mut canvas[((296 + y) * sw + 32 + x) as usize],
                        strip[(y * 296 + x) as usize],
                    );
                }
            }
            paint_controls(
                &mut strip,
                296,
                36,
                296,
                36,
                48,
                false,
                true,
                COLORREF(0xFFFFFF),
                COLORREF(0x68cbff),
                Key::Queue,
                Playback {
                    mode: Mode::One,
                    playing: false,
                    ..base_p
                },
            );
            for y in 0..36 {
                for x in 0..296 {
                    blend_over(
                        &mut canvas[((296 + y) * sw + 360 + x) as usize],
                        strip[(y * 296 + x) as usize],
                    );
                }
            }
            // Compact dark strip (184×32).
            let mut compact = vec![0u32; 184 * 32];
            paint_controls(
                &mut compact,
                184,
                32,
                184,
                32,
                40,
                false,
                true,
                COLORREF(0xFFFFFF),
                COLORREF(0x68cbff),
                Key::Detach,
                Playback {
                    mode: Mode::All,
                    playing: true,
                    ..base_p
                },
            );
            for y in 0..32 {
                for x in 0..184 {
                    blend_over(
                        &mut canvas[((298 + y) * sw + 690 + x) as usize],
                        compact[(y * 184 + x) as usize],
                    );
                }
            }
            // Light taskbar realistic strips (296×36) + light 32px row.
            for (col, &(k, vp)) in variants.iter().enumerate() {
                let ox = 24 + col as i32 * 62 + (52 - 24) / 2;
                let tint = if k.highlighted(vp) {
                    COLORREF(0x184fa4)
                } else {
                    COLORREF(0x1E2024)
                };
                k.paint(vp, tint, 24, |x, y, ink| {
                    blend_over(&mut canvas[((384 + y) * sw + ox + x) as usize], ink);
                });
            }
            paint_controls(
                &mut strip,
                296,
                36,
                296,
                36,
                48,
                false,
                false,
                COLORREF(0x1A1D22),
                COLORREF(0x184fa4),
                Key::Volume,
                Playback {
                    mode: Mode::One,
                    playing: true,
                    ..base_p
                },
            );
            for y in 0..36 {
                for x in 0..296 {
                    blend_over(
                        &mut canvas[((442 + y) * sw + 32 + x) as usize],
                        strip[(y * 296 + x) as usize],
                    );
                }
            }
            paint_controls(
                &mut strip,
                296,
                36,
                296,
                36,
                48,
                false,
                false,
                COLORREF(0x1A1D22),
                COLORREF(0x184fa4),
                Key::Cycle,
                Playback {
                    mode: Mode::Linear,
                    playing: false,
                    ..base_p
                },
            );
            for y in 0..36 {
                for x in 0..296 {
                    blend_over(
                        &mut canvas[((442 + y) * sw + 360 + x) as usize],
                        strip[(y * 296 + x) as usize],
                    );
                }
            }

            let rgb: Vec<u8> = canvas
                .iter()
                .flat_map(|px| {
                    let [_, r, g, b] = px.to_be_bytes();
                    [r, g, b]
                })
                .collect();
            image::save_buffer(path, &rgb, sw as u32, sh as u32, image::ColorType::Rgb8).unwrap();
        }
    }
}
