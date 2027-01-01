//! 共享封面服务：Navidrome 逻辑封面 URI 签发、远程封面防盗链下载、磁盘缓存、白边裁剪与调色板提取。
//! 供 `commands/cover`、`smtc`、`commands/download`、`library` 统一复用，消除跨模块重复实现。

use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::db;
use crate::AppState;

/// 封面磁盘缓存键归一：Navidrome `getCoverArt` 携带动态鉴权参数 `s`/`t`，
/// 剥离易变鉴权段后跨重启也能稳定命中同一缓存文件。
pub fn cover_cache_key(url: &str) -> String {
    if url.starts_with("nd-cover://") {
        return url.to_string();
    }
    if !url.contains("/rest/getCoverArt") {
        return url.to_string();
    }
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let mut kept: Vec<&str> = query
        .split('&')
        .filter(|kv| !kv.starts_with("s=") && !kv.starts_with("t="))
        .collect();
    kept.sort_unstable();
    format!("{base}?{}", kept.join("&"))
}

/// 若封面为逻辑 URI `nd-cover://<id>`，按当前保存的 Navidrome 凭据按需签出真实 URL。
pub fn resolve_cover_url_if_nd(state: &AppState, url: &str) -> Result<String, String> {
    if let Some(cover_id) = url.strip_prefix("nd-cover://") {
        let (server, username) = {
            let conn = state.db.lock();
            (
                db::get_setting(&conn, "navidrome_server").unwrap_or_default(),
                db::get_setting(&conn, "navidrome_username").unwrap_or_default(),
            )
        };
        if server.is_empty() {
            return Err(crate::i18n::pick(
                "尚未连接 Navidrome 服务器",
                "Not connected to a Navidrome server",
            )
            .into());
        }
        return crate::navidrome::resolve_cover_url(&server, &username, cover_id);
    }
    Ok(url.to_string())
}

fn public_ip(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr::*;
    match ip.to_canonical() {
        V4(v) => {
            let [a, b, _, _] = v.octets();
            a > 0
                && a < 224
                && !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (b == 18 || b == 19))
        }
        V6(v) => (v.segments()[0] & 0xe000) == 0x2000,
    }
}

static PUBLIC_COVER_AGENT: parking_lot::RwLock<Option<ureq::Agent>> =
    parking_lot::RwLock::new(None);

pub(crate) fn rebuild_public_agent() {
    *PUBLIC_COVER_AGENT.write() = None;
}

fn public_cover_agent() -> ureq::Agent {
    if let Some(a) = PUBLIC_COVER_AGENT.read().as_ref() {
        return a.clone();
    }
    use std::net::ToSocketAddrs;
    let agent = if let Some(pu) = crate::net::custom_proxy_url() {
        let mut b = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(15))
            .try_proxy_from_env(false);
        if let Ok(proxy) = ureq::Proxy::new(&pu) {
            b = b.proxy(proxy);
        }
        b.build()
    } else {
        ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(15))
            .try_proxy_from_env(false)
            .resolver(|name: &str| {
                let addrs: Vec<_> = name
                    .to_socket_addrs()?
                    .filter(|s| public_ip(s.ip()))
                    .collect();
                if addrs.is_empty() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "Invalid cover host",
                    ));
                }
                Ok(addrs)
            })
            .build()
    };
    *PUBLIC_COVER_AGENT.write() = Some(agent.clone());
    agent
}

/// 统一拉取远程封面字节（自动处理 Navidrome 直连→代理路由与 B 站 / QQ 防盗链 Referer）。
pub fn fetch_remote_cover_bytes(
    raw_url: &str,
    resolved_url: &str,
    max_bytes: u64,
    ua: &str,
) -> Result<Vec<u8>, String> {
    // 仅由已配置的服务器签发的逻辑封面允许走内网。公共封面禁止访问本机/局域网地址。
    let navidrome = raw_url.trim().starts_with("nd-cover://");
    let resp = if navidrome {
        // 已配置的 Navidrome 封面走与 browse/stream/lyrics 一致的直连优先+代理记忆策略，
        // 既允许 http→https 重定向，又复用代理缓存避免海外服每张封面硬等 10s 直连超时。
        crate::net::call_direct_then_proxy(resolved_url, Duration::from_secs(10), |agent| {
            agent
                .get(resolved_url)
                .set("User-Agent", ua)
                .timeout(Duration::from_secs(10))
                .call()
        })
        .map_err(|e| crate::net::sanitize_err(&e))?
    } else {
        let host = crate::net::extract_host(resolved_url);
        if host.is_empty() || crate::net::is_local_host(&host) {
            return Err("Invalid cover host".into());
        }
        let agent = public_cover_agent();
        let mut req = agent
            .get(resolved_url)
            .set("User-Agent", ua)
            .timeout(Duration::from_secs(10));
        if resolved_url.contains("hdslb.com") || resolved_url.contains("bilibili.com") {
            req = req.set("Referer", "https://www.bilibili.com/");
        } else if resolved_url.contains("gtimg.cn") || resolved_url.contains("qq.com") {
            req = req.set("Referer", "https://y.qq.com/");
        }
        req.call().map_err(|e| crate::net::sanitize_err(&e))?
    };
    if !(200..300).contains(&resp.status()) {
        return Err("Invalid cover response".into());
    }

    let mut buf = Vec::new();
    resp.into_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if buf.len() as u64 > max_bytes || image::guess_format(&buf).is_err() {
        return Err(crate::i18n::pick("无效封面", "Invalid cover image").into());
    }
    Ok(buf)
}

/// 裁剪实体扫描专辑封面的非对称白边（供本地曲库与远程封面缓存共用）。
/// 安全保护：
/// - 仅裁剪连续「近白」像素行/列（每边上限 12%）；
/// - 若四条边全部为白边，说明封面本身为纯白底极简设计，不予裁剪；
/// - 返回 `(处理后图像, 是否发生了裁剪)`，无白边时零修改原样返回。
pub fn trim_scan_white_border(img: image::DynamicImage) -> (image::DynamicImage, bool) {
    use image::GenericImageView;
    let (w, h) = img.dimensions();
    if w < 64 || h < 64 {
        return (img, false);
    }

    let is_white_px = |x: u32, y: u32| -> bool {
        // 只检查边缘采样点，避免为 3000×3000 的源图再分配整张 RGB 副本。
        let p = img.get_pixel(x, y).0;
        p[0] >= 236 && p[1] >= 236 && p[2] >= 236
    };

    let row_is_white = |y: u32| -> bool {
        let step = (w / 64).max(1);
        let mut total = 0u32;
        let mut white = 0u32;
        let mut x = 0;
        while x < w {
            total += 1;
            if is_white_px(x, y) {
                white += 1;
            }
            x += step;
        }
        total > 0 && white * 100 >= total * 94
    };

    let col_is_white = |x: u32| -> bool {
        let step = (h / 64).max(1);
        let mut total = 0u32;
        let mut white = 0u32;
        let mut y = 0;
        while y < h {
            total += 1;
            if is_white_px(x, y) {
                white += 1;
            }
            y += step;
        }
        total > 0 && white * 100 >= total * 94
    };

    let max_x = ((w as f32) * 0.12) as u32;
    let max_y = ((h as f32) * 0.12) as u32;

    let mut top = 0u32;
    while top < max_y && row_is_white(top) {
        top += 1;
    }
    let mut bottom = 0u32;
    while bottom < max_y && row_is_white(h - 1 - bottom) {
        bottom += 1;
    }
    let mut left = 0u32;
    while left < max_x && col_is_white(left) {
        left += 1;
    }
    let mut right = 0u32;
    while right < max_x && col_is_white(w - 1 - right) {
        right += 1;
    }

    // 保护纯白底极简设计封面：若四条边全都是白边则不裁剪
    if top > 1 && bottom > 1 && left > 1 && right > 1 {
        return (img, false);
    }
    if top == 0 && bottom == 0 && left == 0 && right == 0 {
        return (img, false);
    }

    // 有白边的那一侧多内缩 1px，去除 JPEG 色度子采样导致的过渡发白细线
    let pad = |v: u32, lim: u32| if v > 0 { (v + 1).min(lim) } else { 0 };
    let t = pad(top, max_y);
    let b = pad(bottom, max_y);
    let l = pad(left, max_x);
    let r = pad(right, max_x);

    let nw = w.saturating_sub(l + r);
    let nh = h.saturating_sub(t + b);
    if nw < 64 || nh < 64 {
        return (img, false);
    }
    (img.crop_imm(l, t, nw, nh), true)
}

/// 封面缓存目录 LRU 上限（200 MB）：每写入 32 次检查一次，超限时删最旧文件。
fn maybe_evict_cover_cache(dir: &Path) {
    const COVER_CACHE_MAX_BYTES: u64 = 200 * 1024 * 1024;
    static WRITE_COUNT: AtomicU64 = AtomicU64::new(0);
    if WRITE_COUNT.fetch_add(1, Ordering::Relaxed) % 32 != 0 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total = 0u64;
    for e in rd.flatten() {
        if !e
            .file_name()
            .to_str()
            .is_some_and(crate::cache_dir::cover_name)
            || !e.file_type().is_ok_and(|t| t.is_file())
        {
            continue;
        }
        let p = e.path();
        if !p.is_file() {
            continue;
        }
        if let Ok(meta) = e.metadata() {
            let len = meta.len();
            let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
            total += len;
            entries.push((p, len, mtime));
        }
    }
    if total <= COVER_CACHE_MAX_BYTES || !crate::cache_dir::managed(dir) {
        return;
    }
    entries.sort_by(|a, b| a.2.cmp(&b.2)); // 旧 -> 新
    let target = (COVER_CACHE_MAX_BYTES * 8) / 10;
    for (p, len, _) in entries {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

fn write_thumbnail(img: &image::DynamicImage, dest: &Path) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let seq = NEXT.fetch_add(1, Ordering::Relaxed);
    let tmp = dest.with_extension(format!("{}.{seq}.tmp", std::process::id()));
    if img
        .thumbnail(160, 160)
        .into_rgb8()
        .save_with_format(&tmp, image::ImageFormat::Jpeg)
        .is_err()
        || std::fs::rename(&tmp, dest).is_err()
    {
        let _ = std::fs::remove_file(tmp);
    }
}

fn cache_stem(url: &str) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    "v3:".hash(&mut h);
    cover_cache_key(url.trim()).hash(&mut h);
    format!("{:016x}", h.finish())
}

#[cfg(windows)]
pub(crate) fn cached_art(root: &std::path::Path, url: &str) -> Option<std::path::PathBuf> {
    let stem = cache_stem(url);
    let dir = root.join("cover-cache");
    [".jpg", ".png", "_s.jpg"]
        .iter()
        .map(|suffix| dir.join(format!("{stem}{suffix}")))
        .find(|p| p.is_file())
}

/// 拉取远程封面并落盘到 `$cache_root/cover-cache/`（裁剪白边、大图缩至 600px、生成 160px `_s.jpg` 缩略图）。
pub fn fetch_cover_to_cache(
    cache_root: PathBuf,
    raw_url: String,
    resolved_url: String,
) -> Result<String, String> {
    if !resolved_url.starts_with("http://") && !resolved_url.starts_with("https://") {
        return Err(crate::i18n::pick("不支持的封面地址", "Unsupported cover URL").into());
    }
    let stem = cache_stem(&raw_url);
    let ext = if resolved_url.contains(".png") {
        "png"
    } else {
        "jpg"
    };

    let dir = cache_root.join("cover-cache");
    let _ = std::fs::create_dir_all(&dir);
    let dest = dir.join(format!("{stem}.{ext}"));
    let thumb_dest = dir.join(format!("{stem}_s.jpg"));
    if dest.metadata().is_ok_and(|m| m.len() > 0) {
        // LRU 按文件淘汰，原图命中时同步保活小图。旧缓存缺小图就在本次
        // 读取时补齐，避免整个歌单长期回退到 600px 解码。
        let now = filetime::FileTime::from_system_time(SystemTime::now());
        let _ = filetime::set_file_mtime(&dest, now);
        if thumb_dest.metadata().is_ok_and(|m| m.len() > 0) {
            let _ = filetime::set_file_mtime(&thumb_dest, now);
        } else if let Ok(reader) =
            image::ImageReader::open(&dest).and_then(|reader| reader.with_guessed_format())
        {
            if let Ok(img) = reader.decode() {
                write_thumbnail(&img, &thumb_dest);
            }
        }
        return Ok(dest.to_string_lossy().into_owned());
    }

    // 网易云 CDN 原图常为 1500~3000px，自动附带 ?param=500y500 降低传输与解码内存
    let req_url = if resolved_url.contains("music.126.net") && !resolved_url.contains("param=") {
        let sep = if resolved_url.contains('?') { '&' } else { '?' };
        format!("{resolved_url}{sep}param=500y500")
    } else {
        resolved_url.clone()
    };

    let buf = fetch_remote_cover_bytes(&raw_url, &req_url, 8 * 1024 * 1024, "Mozilla/5.0")
        .map_err(|msg| {
            crate::i18n::pick(
                format!("封面下载失败: {msg}"),
                format!("Cover download failed: {msg}"),
            )
        })?;
    if buf.len() < 64 {
        return Err(crate::i18n::pick("封面内容为空", "Cover image is empty").into());
    }

    static COVER_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = COVER_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let now_ns = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!("{stem}.{now_ns}.{seq}.tmp"));

    let img = image::load_from_memory(&buf).map_err(|e| e.to_string())?;
    let (img, _) = trim_scan_white_border(img);
    let img = if img.width() > 600 || img.height() > 600 {
        img.thumbnail(600, 600)
    } else {
        img
    };
    if !thumb_dest.exists() {
        write_thumbnail(&img, &thumb_dest);
    }
    // 只发布解码后重新编码的像素数据，确保文件内容与扩展名一致。
    let encoded = if ext == "png" {
        img.save_with_format(&tmp, image::ImageFormat::Png)
    } else {
        img.into_rgb8()
            .save_with_format(&tmp, image::ImageFormat::Jpeg)
    };
    if let Err(e) = encoded {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        if !dest.metadata().is_ok_and(|m| m.len() > 0) {
            return Err(e.to_string());
        }
    }
    #[cfg(windows)]
    crate::taskbar_lyric::peek::art_ready(&raw_url);
    maybe_evict_cover_cache(&dir);
    Ok(dest.to_string_lossy().into_owned())
}

/// 从图像字节提取 3~4 个代表色（HSL 字符串）：
/// - 12 桶色相分桶（30°/桶），高饱和像素加权，挑出彼此色相可区分的代表色
/// - 保留真实明度区间（24%~72%），由前端按深/浅主题各自映射为深邃氛围或清透粉彩
/// - 纯黑白/低饱和灰度封面保留低饱和中性调，不强行染成假红色；单色封面自动补齐邻近和谐色
pub fn extract_palette_from_bytes(buf: &[u8]) -> Result<Vec<String>, String> {
    let img = image::load_from_memory(buf).map_err(|e| e.to_string())?;
    let rgb = img.thumbnail(48, 48).into_rgb8();
    drop(img);

    let mut buckets: BTreeMap<i64, (f64, f64, f64, f64)> = BTreeMap::new();
    let mut chrom_pixels = 0usize;
    let mut valid_pixels = 0usize;
    let mut neutral_acc = (0.0f64, 0.0f64, 0.0f64, 0.0f64);

    for p in rgb.pixels() {
        let (r, g, b) = (
            p[0] as f64 / 255.0,
            p[1] as f64 / 255.0,
            p[2] as f64 / 255.0,
        );
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let lum = r * 0.299 + g * 0.587 + b * 0.114;
        if lum < 0.05 || lum > 0.96 {
            continue;
        }
        valid_pixels += 1;
        let sat = if max <= 1e-6 { 0.0 } else { (max - min) / max };
        if sat < 0.14 {
            neutral_acc.0 += r;
            neutral_acc.1 += g;
            neutral_acc.2 += b;
            neutral_acc.3 += 1.0;
            continue;
        }
        chrom_pixels += 1;
        let d = max - min;
        let mut hue = 0.0;
        if d > 1e-6 {
            if max == r {
                hue = ((g - b) / d) % 6.0;
            } else if max == g {
                hue = (b - r) / d + 2.0;
            } else {
                hue = (r - g) / d + 4.0;
            }
            hue *= 60.0;
            if hue < 0.0 {
                hue += 360.0;
            }
        }
        let bucket = ((hue / 30.0).floor() as i64).rem_euclid(12);
        let mid_bonus = 1.0 - ((lum - 0.5).abs() * 0.65);
        let w = (0.25 + sat * sat * 2.4) * mid_bonus.max(0.35);
        let e = buckets.entry(bucket).or_insert((0.0, 0.0, 0.0, 0.0));
        e.0 += r * w;
        e.1 += g * w;
        e.2 += b * w;
        e.3 += w;
    }

    let rgb_to_hsl = |r: f64, g: f64, b: f64| -> (f64, f64, f64) {
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let l = (max + min) / 2.0;
        let d = max - min;
        if d <= 1e-6 {
            return (0.0, 0.0, l);
        }
        let s = d / (1.0 - (2.0 * l - 1.0).abs()).max(1e-6);
        let mut h = if max == r {
            ((g - b) / d) % 6.0
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        h *= 60.0;
        if h < 0.0 {
            h += 360.0;
        }
        (h, s.clamp(0.0, 1.0), l.clamp(0.0, 1.0))
    };

    let fmt_hsl = |h: f64, s: f64, l: f64| -> String {
        format!(
            "hsl({}, {:.0}%, {:.0}%)",
            (h.rem_euclid(360.0)).round() as i64 % 360,
            s.clamp(0.0, 1.0) * 100.0,
            l.clamp(0.0, 1.0) * 100.0
        )
    };

    if valid_pixels == 0
        || (chrom_pixels as f64) < (valid_pixels as f64) * 0.06
        || buckets.is_empty()
    {
        let (h, s, l) = if neutral_acc.3 > 0.0 {
            let inv = 1.0 / neutral_acc.3;
            rgb_to_hsl(
                neutral_acc.0 * inv,
                neutral_acc.1 * inv,
                neutral_acc.2 * inv,
            )
        } else {
            (210.0, 0.06, 0.45)
        };
        let s_n = s.min(0.14);
        let l_base = l.clamp(0.32, 0.62);
        return Ok(vec![
            fmt_hsl(h, s_n, l_base),
            fmt_hsl(h, (s_n * 0.75).min(0.10), (l_base + 0.10).min(0.72)),
            fmt_hsl(h, (s_n * 0.5).min(0.08), (l_base - 0.10).max(0.24)),
        ]);
    }

    let mut ranked: Vec<(f64, f64, f64, f64)> = buckets.into_values().collect();
    ranked.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));

    let mut picked: Vec<(f64, f64, f64)> = Vec::new();
    let mut skipped: Vec<(f64, f64, f64)> = Vec::new();
    for &(r, g, b, w) in &ranked {
        let inv = 1.0 / w.max(1e-6);
        let (h, s, l) = rgb_to_hsl(
            (r * inv).clamp(0.0, 1.0),
            (g * inv).clamp(0.0, 1.0),
            (b * inv).clamp(0.0, 1.0),
        );
        let too_close = picked.iter().any(|&(ph, _, _)| {
            let diff = (h - ph).abs();
            diff.min(360.0 - diff) < 24.0
        });
        if !too_close {
            picked.push((h, s, l));
            if picked.len() >= 4 {
                break;
            }
        } else {
            skipped.push((h, s, l));
        }
    }
    for c in skipped {
        if picked.len() >= 4 {
            break;
        }
        picked.push(c);
    }

    if let Some(&(h0, s0, l0)) = picked.first() {
        if picked.len() == 1 {
            picked.push((
                (h0 + 22.0) % 360.0,
                (s0 * 0.92).max(0.32),
                (l0 + 0.08).min(0.70),
            ));
            picked.push((
                (h0 + 338.0) % 360.0,
                (s0 * 0.85).max(0.28),
                (l0 - 0.08).max(0.24),
            ));
        } else if picked.len() == 2 {
            let (_h1, s1, l1) = picked[1];
            picked.push((
                (h0 + 18.0) % 360.0,
                ((s0 + s1) * 0.45).max(0.30),
                ((l0 + l1) * 0.5).clamp(0.28, 0.68),
            ));
        }
    }

    let out = picked
        .into_iter()
        .map(|(h, s, l)| {
            let s_out = (s * 1.12).clamp(0.34, 0.92);
            let l_out = l.clamp(0.26, 0.72);
            fmt_hsl(h, s_out, l_out)
        })
        .collect();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cached_cover_repairs_missing_thumbnail_without_network() {
        let root = std::env::temp_dir().join(format!("rm-thumb-{}", std::process::id()));
        let dir = root.join("cover-cache");
        std::fs::create_dir_all(&dir).unwrap();
        let url = "https://example.invalid/art.jpg";
        let mut h = std::collections::hash_map::DefaultHasher::new();
        "v3:".hash(&mut h);
        cover_cache_key(url).hash(&mut h);
        let stem = format!("{:016x}", h.finish());
        let full = dir.join(format!("{stem}.jpg"));
        let small = dir.join(format!("{stem}_s.jpg"));
        let _ = std::fs::remove_file(&small);
        // CDN 实际格式可能与 URL 扩展名不符。
        image::RgbImage::new(600, 450)
            .save_with_format(&full, image::ImageFormat::Png)
            .unwrap();
        let hit = fetch_cover_to_cache(root.clone(), url.into(), url.into()).unwrap();
        assert_eq!(Path::new(&hit), full);
        assert_eq!(image::image_dimensions(&small).unwrap(), (160, 120));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn border_sampling_preserves_plain_images_and_crops_one_sided_scans() {
        let mut img = image::RgbaImage::from_pixel(100, 100, image::Rgba([20, 80, 200, 255]));
        assert!(!trim_scan_white_border(img.clone().into()).1);
        for y in 0..100 {
            for x in 0..5 {
                img.put_pixel(x, y, image::Rgba([250, 250, 250, 255]));
            }
        }
        let (trimmed, changed) = trim_scan_white_border(img.into());
        assert!(changed);
        assert_eq!((trimmed.width(), trimmed.height()), (94, 100));
    }
}

/// 同步任务体：支持本地封面文件路径、远程 HTTP(S) 封面直链与逻辑 `nd-cover://`。
pub fn extract_cover_palette(raw_url: String, resolved_url: String) -> Result<Vec<String>, String> {
    let raw = raw_url.trim();
    if raw.is_empty() {
        return Ok(vec![]);
    }

    static CACHE: OnceLock<Mutex<(HashMap<String, Vec<String>>, Vec<String>)>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new((HashMap::new(), Vec::new())));
    let cache_key = cover_cache_key(raw);
    if let Some(hit) = cache.lock().ok().and_then(|g| g.0.get(&cache_key).cloned()) {
        return Ok(hit);
    }

    let resolved = resolved_url.trim();
    let buf: Vec<u8> = if resolved.starts_with("http://") || resolved.starts_with("https://") {
        let req_url = if resolved.contains("music.126.net") && !resolved.contains("param=") {
            let sep = if resolved.contains('?') { '&' } else { '?' };
            format!("{resolved}{sep}param=350y350")
        } else {
            resolved.to_string()
        };
        let mut tmp: Vec<u8> = Vec::new();
        for _ in 0..2 {
            tmp.clear();
            if let Ok(bytes) = fetch_remote_cover_bytes(
                raw,
                &req_url,
                12 * 1024 * 1024,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            ) {
                tmp = bytes;
            }
            if !tmp.is_empty() {
                break;
            }
        }
        tmp
    } else {
        let p = Path::new(raw);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !p.is_file()
            || !matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif"
            )
            || p.metadata()
                .map(|m| m.len() > 16 * 1024 * 1024)
                .unwrap_or(true)
        {
            return Ok(vec![]);
        }
        std::fs::read(p).unwrap_or_default()
    };

    if buf.is_empty() {
        return Ok(vec![]);
    }
    let out = extract_palette_from_bytes(&buf)?;
    if !out.is_empty() {
        if let Ok(mut g) = cache.lock() {
            let (map, order) = &mut *g;
            if !map.contains_key(&cache_key) {
                order.push(cache_key.clone());
                while order.len() > 128 {
                    let old = order.remove(0);
                    map.remove(&old);
                }
            }
            map.insert(cache_key, out.clone());
        }
    }
    Ok(out)
}
