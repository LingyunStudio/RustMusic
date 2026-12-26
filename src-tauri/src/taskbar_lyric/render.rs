//! 任务栏歌词：DirectWrite/Direct2D 渲染与托盘锚定定位。

use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT, SIZE};
use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_RECT_F,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Brush, ID2D1DCRenderTarget, ID2D1Factory, ID2D1SolidColorBrush,
    D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_RENDER_TARGET_USAGE_NONE,
    D2D1_TEXT_ANTIALIAS_MODE_DEFAULT, D2D1_ANTIALIAS_MODE_ALIASED, D2D1_ROUNDED_RECT,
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
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, ScreenToClient,
    SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    HBITMAP, HDC, HGDIOBJ,
};
use windows::core::w;
use windows_numerics::Vector2;
use super::*;

/// DWrite/D2D 渲染上下文（渲染线程私有；COM 指针不跨线程使用）
struct RenderCtx {
    dwrite: IDWriteFactory,
    d2d: ID2D1Factory,
    params: IDWriteRenderingParams,
    rt: Option<ID2D1DCRenderTarget>,
    format: Option<(IDWriteTextFormat, i32)>,
    icons: Option<(IDWriteTextFormat, i32)>,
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
        icons: None,
        brush: None,
        brush_color: 0,
    })
}


#[derive(Clone, Copy, PartialEq, Eq)]
enum AnchorKind {
    Vertical { docked_left: bool },
    Primary { notify_client_x: i32 },
    Secondary { zone_client_x: i32 },
}

#[derive(PartialEq, Eq)]
struct RenderedKey {
    taskbar_w: i32,
    taskbar_h: i32,
    slot: position::Slot,
    anchor: AnchorKind,
    color: u32,
    accent: u32,
    progress: Option<u16>,
    controls: Option<(controls::Bar, bool, Mode)>,
    text: String,
}

static LAST_RENDERED: std::sync::OnceLock<
    parking_lot::Mutex<std::collections::HashMap<isize, RenderedKey>>,
> = std::sync::OnceLock::new();

fn last_rendered() -> &'static parking_lot::Mutex<std::collections::HashMap<isize, RenderedKey>> {
    LAST_RENDERED.get_or_init(|| parking_lot::Mutex::new(std::collections::HashMap::new()))
}

/// 销毁歌词窗口时同步移除脏检查缓存项，防止 HWND 重建后遗留陈旧条目
pub(super) fn forget_hwnd(hwnd: isize) {
    last_rendered().lock().remove(&hwnd);
}

pub(super) fn last_slot(hwnd: HWND) -> Option<position::Slot> {
    last_rendered().lock().get(&(hwnd.0 as isize)).map(|k| k.slot)
}

pub(super) unsafe fn default_slot(tray: HWND, rect: &RECT) -> Option<position::Slot> {
    let anchor = resolve_anchor(tray, rect, rect.right - rect.left, rect.bottom - rect.top);
    layout_slot(tray, rect, anchor, None, false)
}

fn layout_slot(tray: HWND, rect: &RECT, anchor: AnchorKind, center: Option<i32>, dragging: bool) -> Option<position::Slot> {
    let taskbar_w = rect.right - rect.left;
    let taskbar_h = rect.bottom - rect.top;
    let thickness = taskbar_h.min(taskbar_w);
    let length = taskbar_h.max(taskbar_w);
    let boundary = match anchor {
        AnchorKind::Vertical { .. } => length,
        AnchorKind::Primary { notify_client_x } => notify_client_x,
        AnchorKind::Secondary { zone_client_x } => zone_client_x,
    };
    let inset = scale(thickness, 4);
    let end = boundary.min(length) - scale(thickness, 8);
    let occupied = if dragging { Vec::new() } else { zone::occupied(tray, *rect) };
    let normal = scale(thickness, 22).clamp(16, 32) * controls::COUNT as i32;
    position::choose(inset, end, center, &occupied, inset, normal)
}

/// 常态选择最接近用户偏好的空位，拖动中直接跟随鼠标。
pub(super) unsafe fn render_line(hwnd: HWND, tray: HWND, state: &Shared) {
    let controls = controls::active(hwnd).map(|bar| (bar, state.playing, state.mode));
    let text = if controls.is_some() { "" } else if state.text.is_empty() { "♪ RustMusic" } else { &state.text };
    let progress = if controls.is_some() { None } else { state.progress };
    let theme = default_color();
    let custom = resolve_color(state.color.as_deref());
    let color = if progress.is_some() || controls.is_some() { theme } else { custom };
    let accent = if custom != theme {
        custom
    } else if theme.0 == 0 {
        COLORREF(0x706900)
    } else {
        COLORREF(0xbedf43)
    };
    let mut guard = CTX.lock();
    static WARNED: AtomicBool = AtomicBool::new(false);
    let Some(ctx) = guard.as_mut() else {
        if !WARNED.swap(true, Ordering::Relaxed) {
            eprintln!("[taskbar-lyric] 渲染上下文未就绪，歌词不可用");
        }
        return;
    };

    let mut tray_r = RECT::default();
    let _ = GetWindowRect(tray, &mut tray_r);
    let taskbar_w = tray_r.right - tray_r.left;
    let taskbar_h = tray_r.bottom - tray_r.top;
    if taskbar_w <= 0 || taskbar_h <= 0 {
        return;
    }

    // 先算锚定输入并做脏检查：窗口可见且任务栏尺寸/锚点边界/颜色/文字均未变化时，
    // 直接跳过 UTF-16 转换、DirectWrite 排版（fit_text）与 GDI/D2D 重绘。
    let anchor = resolve_anchor(tray, &tray_r, taskbar_w, taskbar_h);
    let thickness = taskbar_h.min(taskbar_w);
    let inset = scale(thickness, 4);
    let dragging = controls::dragging(hwnd);
    let center = dragging.or_else(|| position::preferred(tray, taskbar_h.max(taskbar_w)));
    let Some(slot) = layout_slot(tray, &tray_r, anchor, center, dragging.is_some()) else {
        // 没有可操作的空间，等待图标减少，避免挡住系统按钮。
        let _ = ShowWindow(hwnd, windows::Win32::UI::WindowsAndMessaging::SW_HIDE);
        return;
    };
    let controls = controls.map(|(bar,p,m)| (bar.fit(slot.length()),p,m));
    let rendered_map = last_rendered();
    let key_hwnd = hwnd.0 as isize;
    if IsWindowVisible(hwnd).as_bool() {
        let map = rendered_map.lock();
        if let Some(prev) = map.get(&key_hwnd) {
            if prev.taskbar_w == taskbar_w
                && prev.taskbar_h == taskbar_h
                && prev.anchor == anchor
                && prev.slot == slot
                && prev.color == color.0
                && prev.accent == accent.0
                && prev.progress == progress
                && prev.controls == controls
                && prev.text == text
            {
                drop(map);
                raise_lyric(hwnd);
                return;
            }
        }
    }

    let font_px = ((thickness as f32 * 0.34).clamp(12.0, 20.0)).round() as i32;
    let Some(format) = ensure_format(ctx, font_px) else {
        return;
    };

    // 测量与截断（DirectWrite 排版，超宽二分 + 省略号）
    let wide: Vec<u16> = text.encode_utf16().collect();
    let max_w = if taskbar_w < taskbar_h {
        (taskbar_w - 8 - 2 * scale(thickness, 8)).max(1)
    } else {
        (taskbar_w * 35 / 100).clamp(80, 560).min(slot.length() - 8)
    } as f32;
    let max_h = thickness as f32 * 2.0;
    let pad = 4i32;
    let (layout, w, h) = if let Some((bar, _, _)) = controls {
        (None, bar.width, bar.height)
    } else {
        let Some((layout, text_w, line_h)) = fit_text(ctx, &format, &wide, max_w, max_h) else {
            return;
        };
        let w = (text_w.ceil() as i32).max(1) + pad * 2;
        let h = (line_h.ceil() as i32) + 2 * scale(thickness, 2);
        (Some((layout, text_w, line_h)), w, h)
    };
    if w <= pad * 2 || h <= 0 {
        return;
    }

    // 锚点（子窗口坐标 = 任务栏客户区坐标）
    let (x, y) = if let AnchorKind::Vertical { docked_left } = anchor {
        let gap = scale(thickness, 8);
        let x = if docked_left { taskbar_w - w - gap } else { gap };
        (x.max(inset), slot.origin(h))
    } else {
        (slot.origin(w), (taskbar_h - h) / 2)
    };

    let Some(mut buf) = FrameBuf::new(w, h) else {
        return;
    };
    let Some(rt) = ensure_rt(ctx, buf.dc, w, h) else {
        return;
    };
    let Some(brush) = ensure_brush(ctx, &rt, color) else {
        return;
    };
    let Ok(brush_base) = brush.cast::<ID2D1Brush>() else {
        return;
    };
    rt.BeginDraw();
    // 分层窗口 alpha 为零的像素会穿透鼠标。圆角外也保留最低非零值。
    rt.Clear(Some(&D2D1_COLOR_F { a: 1.0 / 255.0, ..Default::default() }));
    // 透明任务栏上仍要保证歌词与控件能从下方应用内容中辨认出来。
    let background = if theme.0 == 0 { COLORREF(0xf8f6f4) } else { COLORREF(0x29231e) };
    brush.SetColor(&rgba(background, if controls.is_some() { 0.93 } else { 0.76 }));
    rt.FillRoundedRectangle(
        &D2D1_ROUNDED_RECT {
            rect: D2D_RECT_F { left: 0.0, top: 0.0, right: w as f32, bottom: h as f32 },
            radiusX: 6.0,
            radiusY: 6.0,
        },
        &brush,
    );
    if let Some((bar, playing, _)) = controls {
        draw_controls(ctx, &rt, &brush, bar, playing, color, accent);
    } else if let Some((layout, text_w, line_h)) = layout {
        let origin = Vector2 { X: pad as f32, Y: (h as f32 - line_h) / 2.0 };
        let split = progress.map(|p| (origin.X + text_w * p as f32 / 1000.0).round()).unwrap_or(0.0);
        // 两段互斥裁剪，避免已唱部分叠画时字形边缘变粗。
        for (left, right, ink) in [(0.0, split, accent), (split, w as f32, color)] {
            if right <= left { continue; }
            brush.SetColor(&rgba(ink, 1.0));
            rt.PushAxisAlignedClip(&D2D_RECT_F { left, top: 0.0, right, bottom: h as f32 },
                D2D1_ANTIALIAS_MODE_ALIASED);
            rt.DrawTextLayout(origin, &layout, &brush_base, D2D1_DRAW_TEXT_OPTIONS_NONE);
            rt.PopAxisAlignedClip();
        }
    }
    if let Err(e) = rt.EndDraw(None, None) {
        eprintln!("[taskbar-lyric] D2D 绘制失败，丢弃缓存以便下次重建: {e}");
        ctx.rt = None;
        ctx.brush = None;
        return;
    }

    if let Some((bar, _, mode)) = controls {
        let side = bar.icon_size();
        let (cx, cy) = bar.center(3);
        let ink = if mode == Mode::Order { color } else { accent };
        let pixels = buf.pixels();
        // DIB 是预乘 BGRA，蒙版与已绘制的悬停底色做 source-over 混合。
        let [r, g, b, _] = ink.0.to_le_bytes();
        for (x, y, alpha) in mode.mask(side as u32).enumerate_pixels() {
            let a = alpha.0[0] as u32;
            let i = (cy - side / 2 + y as i32) * w + cx - side / 2 + x as i32;
            let dst = &mut pixels[i as usize];
            let mut channels = dst.to_le_bytes();
            for (d, s) in channels.iter_mut().zip([b, g, r, 255]) {
                *d = ((s as u32 * a + *d as u32 * (255 - a) + 127) / 255) as u8;
            }
            *dst = u32::from_le_bytes(channels);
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
    if let Err(e) = res {
        eprintln!("[taskbar-lyric] UpdateLayeredWindow 失败: {e}");
        return;
    }
    let _ = ShowWindow(hwnd, SHOW_WINDOW_CMD(SW_SHOWNOACTIVATE.0));
    // 保持位于任务栏其它子窗口（XAML 岛）之上；开销可忽略，每次渲染顺手断言
    raise_lyric(hwnd);
    rendered_map.lock().insert(
        key_hwnd,
        RenderedKey {
            taskbar_w,
            taskbar_h,
            anchor,
            slot,
            color: color.0,
            accent: accent.0,
            progress,
            controls,
            text: text.to_string(),
        },
    );
}

fn rgba(color: COLORREF, a: f32) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: (color.0 & 0xff) as f32 / 255.0,
        g: ((color.0 >> 8) & 0xff) as f32 / 255.0,
        b: ((color.0 >> 16) & 0xff) as f32 / 255.0,
        a,
    }
}

unsafe fn draw_controls(
    ctx: &mut RenderCtx,
    rt: &ID2D1DCRenderTarget,
    brush: &ID2D1SolidColorBrush,
    bar: controls::Bar,
    playing: bool,
    color: COLORREF,
    accent: COLORREF,
) {
    use windows::Win32::Graphics::DirectWrite::{
        DWRITE_MEASURING_MODE_NATURAL, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
        DWRITE_TEXT_ALIGNMENT_CENTER,
    };
    let px = bar.icon_size();
    if ctx.icons.as_ref().map(|(_, size)| *size) != Some(px) {
        let Ok(format) = ctx.dwrite.CreateTextFormat(
            w!("Segoe MDL2 Assets"), None, DWRITE_FONT_WEIGHT_NORMAL,
            DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, px as f32, w!(""),
        ) else { return };
        let _ = format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
        let _ = format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
        ctx.icons = Some((format, px));
    }
    let Some((format, _)) = &ctx.icons else { return };
    let icons: [u16; controls::COUNT] = [0xe892, if playing { 0xe769 } else { 0xe768 }, 0xe893, 0, 0xe8a7, 0];
    let w = bar.width as f32;
    let h = bar.height as f32;
    for (i, glyph) in icons.into_iter().enumerate() {
        let start = i as f32 / controls::COUNT as f32;
        let end = (i + 1) as f32 / controls::COUNT as f32;
        let rect = if bar.vertical {
            D2D_RECT_F { left: 0.0, top: h * start, right: w, bottom: h * end }
        } else {
            D2D_RECT_F { left: w * start, top: 0.0, right: w * end, bottom: h }
        };
        if bar.hot == i {
            brush.SetColor(&rgba(color, 0.14));
            rt.FillRoundedRectangle(&D2D1_ROUNDED_RECT { rect, radiusX: 5.0, radiusY: 5.0 }, brush);
        }
        if i == 3 { continue; }
        let ink = if i == 1 { accent } else { color };
        brush.SetColor(&rgba(ink, 1.0));
        if i == controls::MOVE {
            // 直接绘制四向箭头，避免旧版系统图标字体缺字。
            let (x,y) = bar.center(i);
            let radius = px as f32 * 0.45;
            for (dx,dy) in [(1.,0.),(-1.,0.),(0.,1.),(0.,-1.)] {
                let point = |a:f32,b:f32| Vector2 {
                    X:x as f32 + (dx*a-dy*b)*radius,
                    Y:y as f32 + (dy*a+dx*b)*radius,
                };
                for p in [point(0.,0.),point(0.62,0.36),point(0.62,-0.36)] {
                    rt.DrawLine(p,point(1.,0.),brush,(px as f32/11.).max(1.),None);
                }
            }
            continue;
        }
        rt.DrawText(&[glyph], format, &rect, brush, D2D1_DRAW_TEXT_OPTIONS_NONE, DWRITE_MEASURING_MODE_NATURAL);
    }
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

unsafe fn resolve_anchor(tray: HWND, tray_r: &RECT, taskbar_w: i32, taskbar_h: i32) -> AnchorKind {
    if taskbar_w < taskbar_h {
        return AnchorKind::Vertical {
            docked_left: {
                use windows::Win32::Graphics::Gdi::{
                    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
                };
                let mut m = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                let mon = MonitorFromWindow(tray, MONITOR_DEFAULTTONEAREST);
                let _ = GetMonitorInfoW(mon, &mut m);
                tray_r.left <= m.rcMonitor.left
            },
        };
    }
    if let Some(tn) = find_tray_notify(tray) {
        // 主屏（有托盘区窗口）：托盘区左缘
        let mut tn_r = RECT::default();
        if GetWindowRect(tn, &mut tn_r).is_ok() && tn_r.right > tn_r.left {
            let mut pt = POINT { x: tn_r.left, y: 0 };
            if ScreenToClient(tray, &mut pt).as_bool() && (1..taskbar_w).contains(&pt.x) {
                return AnchorKind::Primary { notify_client_x: pt.x };
            }
        }
    }
    // 副屏时钟没有独立的托盘窗口，始终保留时钟区，其他按钮由 UIA 补充。
    AnchorKind::Secondary { zone_client_x: taskbar_w - scale(taskbar_h, 96) }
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

/// DWM 在主窗口线程请求缩略图，不能借用任务栏歌词线程的单线程 D2D 目标。
pub(super) unsafe fn draw_thumbnail_labels(
    buf: &FrameBuf,
    width: i32,
    height: i32,
    labels: &[(&str, RECT, i32, COLORREF)],
) -> Option<()> {
    thread_local! {
        static PREVIEW_CTX: std::cell::RefCell<Option<RenderCtx>> = const { std::cell::RefCell::new(None) };
    }
    PREVIEW_CTX.with(|cell| {
        let mut slot = cell.try_borrow_mut().ok()?;
        if slot.is_none() {
            *slot = init_ctx().ok();
        }
        let ctx = slot.as_mut()?;
        let rt = ensure_rt(ctx, buf.dc, width, height)?;
        let brush = ensure_brush(ctx, &rt, COLORREF(0xffffff))?;
        let mut rows = Vec::with_capacity(labels.len());
        for &(text, rect, px, color) in labels {
            let format = ensure_format(ctx, px)?;
            let wide: Vec<_> = text.encode_utf16().collect();
            let (layout, _, line_h) = fit_text(
                ctx, &format, &wide, (rect.right - rect.left) as f32, height as f32,
            )?;
            let origin = Vector2 {
                X: rect.left as f32,
                Y: ((rect.top + rect.bottom) as f32 * 0.5 - line_h * 0.5).round(),
            };
            rows.push((layout, origin, color));
        }
        rt.BeginDraw();
        rt.Clear(Some(&rgba(COLORREF(0x1d1712), 1.0)));
        for (layout, origin, color) in rows {
            brush.SetColor(&rgba(color, 1.0));
            rt.DrawTextLayout(origin, &layout, &brush, D2D1_DRAW_TEXT_OPTIONS_NONE);
        }
        if rt.EndDraw(None, None).is_err() {
            ctx.rt = None;
            ctx.brush = None;
            return None;
        }
        Some(())
    })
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
    let rect = RECT { left: 0, top: 0, right: w, bottom: h };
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
        let c = rgba(color, 1.0);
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
    let layout = ctx.dwrite.CreateTextLayout(text, format, max_w, max_h).ok()?;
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
    pub(super) dc: HDC,
    pub(super) bmp: HBITMAP,
    bits: *mut u32,
    len: usize,
    old: HGDIOBJ,
}

impl FrameBuf {
    pub(super) unsafe fn pixels(&mut self) -> &mut [u32] {
        let _ = windows::Win32::Graphics::Gdi::GdiFlush();
        std::slice::from_raw_parts_mut(self.bits, self.len)
    }

    pub(super) unsafe fn new(w: i32, h: i32) -> Option<Self> {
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
        Some(Self { dc, bmp, old, bits: bits.cast(), len: w as usize * h as usize })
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

// ---------- 显示器列表（供设置界面选择） ----------
