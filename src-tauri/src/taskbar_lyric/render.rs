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
/// DWrite/D2D 工厂与默认渲染参数（伽马 2.2 + 对比度增强：
/// 与 ClearType 的视觉粗细对齐，避免 GDI 灰度路径的"发虚"观感）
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
    color: COLORREF,
    text: String,
    fill: Option<u16>,
    controls: Option<(Key, Playback)>,
}
static LAST: std::sync::LazyLock<Mutex<std::collections::HashMap<isize, RenderedKey>>> =
    std::sync::LazyLock::new(Default::default);
pub(super) fn forget_hwnd(hwnd: isize) {
    LAST.lock().remove(&hwnd);
}

pub(super) unsafe fn render_line(hwnd: HWND, tray: HWND, state: &Shared) -> bool {
    let mut rect = RECT::default();
    if GetWindowRect(tray, &mut rect).is_err() {
        return false;
    }
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    let thickness = width.min(height);
    let unit = thickness.clamp(32, 96);
    let (hover, centre) = input::view(hwnd, tray, width.max(height));
    let Some((start, len)) = zone::place(tray, rect, unit, centre).filter(|_| thickness >= 16)
    else {
        let _ = ShowWindow(hwnd, SW_HIDE);
        return false;
    };
    let cross = scale(unit, 36).min(thickness);
    let inset = (thickness - cross) / 2;
    let vertical = height > width;
    let (x, y, w, h) = if vertical {
        (inset, start, cross, len)
    } else {
        (start, inset, len, cross)
    };
    let color = resolve_color(state.color.as_deref());
    let key = RenderedKey {
        rect: (x, y, w, h),
        color,
        text: if hover.is_some() {
            String::new()
        } else {
            state.text.clone()
        },
        fill: state.fill.filter(|_| hover.is_none()),
        controls: hover.map(|k| (k, state.playback)),
    };
    let id = hwnd.0 as isize;
    if LAST.lock().get(&id) == Some(&key) && IsWindowVisible(hwnd).as_bool() {
        raise_lyric(hwnd);
        return true;
    }
    let Some(mut buf) = FrameBuf::new(
        if hover.is_some() { w } else { len },
        if hover.is_some() { h } else { cross },
    ) else {
        return false;
    };
    let accent = if default_color().0 & 255 > 128 {
        COLORREF(0x68cbff)
    } else {
        COLORREF(0x184fa4)
    };
    if let Some((hot, p)) = key.controls {
        let pixels = buf.pixels();
        let count = STRIP.len() as i32;
        let size = (len / count - 2).min(scale(unit, 20)).min(cross - 2);
        // Nonzero alpha keeps the spaces between glyphs hit-testable.
        pixels.fill(0x01000000);
        for (i, button) in STRIP.into_iter().enumerate() {
            let mid = (2 * i as i32 + 1) * len / (2 * count);
            let (cx, cy) = if vertical {
                (cross / 2, mid)
            } else {
                (mid, cross / 2)
            };
            let tint = if button == hot || button.highlighted(p) {
                accent
            } else {
                color
            };
            if button == hot {
                let r = (size / 2 + 4).min(cross / 2).min(len / (2 * count));
                for j in -r..r {
                    for i in -r..r {
                        if i * i + j * j <= r * r {
                            pixels[((cy + j) * w + cx + i) as usize] = 0x240e0e0e;
                        }
                    }
                }
            }
            button.paint(p, tint, size, |a, b, argb| {
                let pixel = &mut pixels[((cy + b - size / 2) * w + cx + a - size / 2) as usize];
                if argb >> 24 > *pixel >> 24 {
                    *pixel = argb;
                }
            });
        }
    } else {
        let mut guard = CTX.lock();
        let Some(ctx) = guard.as_mut() else {
            return false;
        };
        let Some(format) = ensure_format(ctx, scale(unit, 17)) else {
            return false;
        };
        let text = if key.text.is_empty() {
            "RustMusic"
        } else {
            &key.text
        };
        let wide: Vec<u16> = text.encode_utf16().collect();
        let Some((layout, text_w, line_h)) =
            fit_text(ctx, &format, &wide, (len - 10) as f32, cross as f32)
        else {
            return false;
        };
        let Some(rt) = ensure_rt(ctx, buf.dc, len, cross) else {
            return false;
        };
        let Some(brush) = ensure_brush(ctx, &rt, color) else {
            return false;
        };
        let Ok(base) = brush.cast::<ID2D1Brush>() else {
            return false;
        };
        let origin = Vector2 {
            X: (len as f32 - text_w) / 2.,
            Y: (cross as f32 - line_h) / 2.,
        };
        rt.BeginDraw();
        rt.Clear(Some(&D2D1_COLOR_F {
            a: 1. / 255.,
            ..Default::default()
        }));
        rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
        if let Some(fill) = key.fill {
            let clip = D2D_RECT_F {
                left: 0.,
                top: 0.,
                right: origin.X + text_w * fill as f32 / 1000.,
                bottom: cross as f32,
            };
            rt.PushAxisAlignedClip(&clip, D2D1_ANTIALIAS_MODE_ALIASED);
            let old = brush.GetColor();
            brush.SetColor(&D2D1_COLOR_F {
                r: (accent.0 & 255) as f32 / 255.,
                g: ((accent.0 >> 8) & 255) as f32 / 255.,
                b: (accent.0 >> 16) as f32 / 255.,
                a: 1.,
            });
            rt.DrawTextLayout(origin, &layout, &base, D2D1_DRAW_TEXT_OPTIONS_NONE);
            brush.SetColor(&old);
            rt.PopAxisAlignedClip();
        }
        if rt.EndDraw(None, None).is_err() {
            ctx.rt = None;
            ctx.brush = None;
            return false;
        }
        if vertical {
            let Some(mut rotated) = FrameBuf::new(cross, len) else {
                return false;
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
        return false;
    }
    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    raise_lyric(hwnd);
    LAST.lock().insert(id, key);
    IsWindowVisible(hwnd).as_bool()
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
                let _ = rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_DEFAULT);
                let _ = rt.SetTextRenderingParams(Some(&ctx.params));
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

/// 排版一帧文本：自然宽度内直接用；超宽二分最长前缀 + "…"。
/// 返回（待绘制布局, 实际宽度 DIP, 行高 DIP）
unsafe fn fit_text(
    ctx: &RenderCtx,
    format: &IDWriteTextFormat,
    text: &[u16],
    max_w: f32,
    max_h: f32,
) -> Option<(IDWriteTextLayout, f32, f32)> {
    let layout = ctx
        .dwrite
        .CreateTextLayout(text, format, max_w, max_h)
        .ok()?;
    let mut m = DWRITE_TEXT_METRICS::default();
    layout.GetMetrics(&mut m).ok()?;
    if m.width <= max_w {
        return Some((layout, m.width, m.height));
    }
    let ell: Vec<u16> = "…".encode_utf16().collect();
    let mut lo = 0usize;
    let mut hi = text.len();
    let mut best: Option<(IDWriteTextLayout, f32, f32)> = None;
    while lo <= hi {
        let mid = (lo + hi) / 2;
        // 避免从 UTF-16 高代理项（Emoji/扩展汉字）中间截断产生乱码方框
        let cut = if mid > 0 && (0xD800..=0xDBFF).contains(&text[mid - 1]) {
            mid - 1
        } else {
            mid
        };
        let mut cand = text[..cut].to_vec();
        cand.extend_from_slice(&ell);
        if let Ok(l) = ctx.dwrite.CreateTextLayout(&cand, format, max_w, max_h) {
            let mut cm = DWRITE_TEXT_METRICS::default();
            if l.GetMetrics(&mut cm).is_ok() && cm.width <= max_w {
                best = Some((l, cm.width, cm.height));
                lo = mid + 1;
                continue;
            }
        }
        if mid == 0 {
            break;
        }
        hi = mid - 1;
    }
    best.or(Some((layout, max_w, m.height)))
}

/// 解析 "#rgb" / "#rrggbb" / "#rrggbbaa"；空/非法 → 默认色（随任务栏深浅）
pub(super) fn resolve_color(color: Option<&str>) -> COLORREF {
    let Some(c) = color.map(str::trim).filter(|c| !c.is_empty()) else {
        return default_color();
    };
    let hex = c.strip_prefix('#').unwrap_or(c);
    let ok = matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|ch| ch.is_ascii_hexdigit());
    if !ok {
        return default_color();
    }
    let v = u32::from_str_radix(hex, 16).unwrap_or(0);
    COLORREF(match hex.len() {
        3 => {
            let (r, g, b) = ((v >> 8) & 0xF, (v >> 4) & 0xF, v & 0xF);
            (r * 17) | ((g * 17) << 8) | ((b * 17) << 16)
        }
        6 => ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF),
        // 带透明度的 #rrggbbaa：忽略 alpha（任务栏文字应不透明），取前 6 位
        _ => {
            let v = v >> 8;
            ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF)
        }
    })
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
