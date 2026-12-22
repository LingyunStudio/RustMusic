//! 网络层公共辅助（issue#8-2）：传输级错误识别、用户可读文案、重试与分场景代理策略。
//!
//! 路由策略：
//! - 国内音源（网易云 / QQ / 酷狗 / B 站）：一律直连（`shared_agent()` / 模块直连 agent）。
//! - GitHub 软件更新（`call_proxy_then_direct`）：自动读取 OS 系统代理（Windows 注册表 /
//!   macOS `scutil` / Linux GNOME·KDE·环境变量），优先走代理，代理不可用或未开代理时自动直连。
//! - Navidrome 自建服（`call_direct_then_proxy`）：局域网/本机地址一律直连；公网地址优先直连，
//!   传输失败且存在系统代理时自动切代理并按主机记忆路由（代理关闭后自动回切直连）。

use std::collections::HashSet;
use std::time::{Duration, Instant};

use parking_lot::RwLock;

/// 通用桌面浏览器 User-Agent（供下载/封面/通用直连请求共用，避免跨平台模块互借常量）
pub const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

static SHARED_AGENT: RwLock<Option<ureq::Agent>> = RwLock::new(None);
/// 曾通过系统代理才连通的公网主机（如海外 Navidrome），后续直接优先走代理避免重复等直连超时；
/// 若代理失效或关闭则自动移出并回退直连。
static PROXY_PREFERRED_HOSTS: RwLock<Option<HashSet<String>>> = RwLock::new(None);
/// 系统代理探测短缓存（5s TTL，传输失败时立刻失效）：避免并发封面/列表请求在 macOS/Linux
/// 反复派生 `scutil`/`gsettings` 子进程，同时保持开关 VPN 后秒级响应。
static DETECTED_PROXY_CACHE: RwLock<Option<(Instant, Option<String>)>> = RwLock::new(None);
/// 代理连接池缓存：同代理地址复用 TCP/TLS Keep-Alive，代理变更或传输失败时自动重建。
static PROXY_AGENT_CACHE: RwLock<Option<(String, ureq::Agent)>> = RwLock::new(None);

fn build_shared_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(20))
        .build()
}

/// 进程级共享直连 HTTP 连接池（复用 TCP/TLS Keep-Alive，传输异常时自动重建）
pub fn shared_agent() -> ureq::Agent {
    if let Some(a) = SHARED_AGENT.read().as_ref() {
        return a.clone();
    }
    let mut w = SHARED_AGENT.write();
    w.get_or_insert_with(build_shared_agent).clone()
}

/// 丢弃旧连接池（网络/代理切换后下次请求重建）
pub fn rebuild_shared_agent() {
    *SHARED_AGENT.write() = None;
}

/// 是否传输级（网络层）错误——非 HTTP 状态码错误，重试或切路由有意义
pub fn is_transport_err(e: &ureq::Error) -> bool {
    matches!(e, ureq::Error::Transport(_))
}

/// 传输错误的用户可读文案（替代裸 ureq 英文文本）
pub fn transport_text() -> &'static str {
    crate::i18n::pick(
        "网络连接失败（请检查网络或代理设置后重试）",
        "Network connection failed (check network or proxy settings and retry)",
    )
}

/// 剥离错误信息里的所有 URL query 敏感参数（防止 Subsonic t/s/u、酷狗 token 泄露到日志/界面）
pub fn sanitize_err(e: &ureq::Error) -> String {
    let raw = e.to_string();
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw.as_str();
    while let Some(q) = rest.find('?') {
        out.push_str(&rest[..q]);
        out.push_str("?<redacted>");
        let after = &rest[q + 1..];
        if let Some(end) = after.find(|c: char| c.is_whitespace() || c == ':' || c == ')' || c == '"' || c == '\'') {
            rest = &after[end..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

/// 带一次传输级重试：`f` 每次调用须新建请求（不复用可疑连接）。
/// 首次传输错误 → 重建连接池并等 600ms 重试一次；仍失败返回友好文案。
pub fn with_retry<T>(mut f: impl FnMut() -> Result<T, ureq::Error>) -> Result<T, String> {
    match f() {
        Ok(v) => Ok(v),
        Err(e) if is_transport_err(&e) => {
            rebuild_shared_agent();
            std::thread::sleep(Duration::from_millis(600));
            f().map_err(|e2| {
                if is_transport_err(&e2) {
                    transport_text().to_string()
                } else {
                    sanitize_err(&e2)
                }
            })
        }
        Err(e) => Err(sanitize_err(&e)),
    }
}

/// 带一次传输级重试（保留原始 ureq::Error——HTTP 状态码错误携带的
/// 响应体需要被调用方读取时使用，如酷狗网关把错误 body 交给上层解析）
pub fn with_retry_raw<T>(mut f: impl FnMut() -> Result<T, ureq::Error>) -> Result<T, ureq::Error> {
    match f() {
        Ok(v) => Ok(v),
        Err(e) if is_transport_err(&e) => {
            rebuild_shared_agent();
            std::thread::sleep(Duration::from_millis(600));
            f()
        }
        Err(e) => Err(e),
    }
}

// ---------- 跨平台系统代理检测与分场景路由 ----------

/// 实时检测操作系统代理地址（无需用户手动配置环境变量），未开启系统代理时回退环境变量：
/// - Windows：注册表 `Internet Settings`（ProxyEnable / ProxyServer）
/// - macOS：`scutil --proxy`（系统网络代理）
/// - Linux：GNOME `gsettings` → KDE `kioslaverc` → 环境变量
fn detect_system_proxy_url_fresh() -> Option<String> {
    #[cfg(windows)]
    if let Some(u) = windows_system_proxy_url() {
        return Some(u);
    }
    #[cfg(target_os = "macos")]
    if let Some(u) = macos_system_proxy_url() {
        return Some(u);
    }
    #[cfg(target_os = "linux")]
    if let Some(u) = linux_system_proxy_url() {
        return Some(u);
    }
    env_proxy_url()
}

fn detect_system_proxy_url() -> Option<String> {
    const TTL: Duration = Duration::from_secs(5);
    if let Some((at, ref cached)) = *DETECTED_PROXY_CACHE.read() {
        if at.elapsed() < TTL {
            return cached.clone();
        }
    }
    let fresh = detect_system_proxy_url_fresh();
    *DETECTED_PROXY_CACHE.write() = Some((Instant::now(), fresh.clone()));
    fresh
}

fn invalidate_proxy_cache() {
    *DETECTED_PROXY_CACHE.write() = None;
    *PROXY_AGENT_CACHE.write() = None;
}

/// 已配置的 Navidrome 封面允许代理回退，内网地址保持直连且不跟随重定向。
pub(crate) fn navidrome_cover_proxy(url: &str) -> Option<ureq::Agent> {
    let host = extract_host(url);
    if host.is_empty() || is_local_host(&host) {
        return None;
    }
    let proxy = ureq::Proxy::new(detect_system_proxy_url()?).ok()?;
    Some(ureq::AgentBuilder::new().proxy(proxy).redirects(0).build())
}

fn proxy_agent_for(proxy_url: &str) -> Option<ureq::Agent> {
    if let Some((ref cached_url, ref agent)) = *PROXY_AGENT_CACHE.read() {
        if cached_url == proxy_url {
            return Some(agent.clone());
        }
    }
    let proxy = ureq::Proxy::new(proxy_url).ok()?;
    let agent = ureq::AgentBuilder::new()
        .proxy(proxy)
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(30))
        .build();
    *PROXY_AGENT_CACHE.write() = Some((proxy_url.to_string(), agent.clone()));
    Some(agent)
}

fn build_direct_agent(connect_timeout: Duration, read_timeout: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(connect_timeout)
        .timeout_read(read_timeout)
        .build()
}

/// 策略：代理优先，传输失败或无代理时自动回退直连（用于 GitHub 软件更新）。
pub fn call_proxy_then_direct<T>(
    read_timeout: Duration,
    f: impl Fn(&ureq::Agent) -> Result<T, ureq::Error>,
) -> Result<T, ureq::Error> {
    if let Some(proxy_url) = detect_system_proxy_url() {
        if let Some(agent) = proxy_agent_for(&proxy_url) {
            match f(&agent) {
                Ok(r) => return Ok(r),
                // 已收到服务端 HTTP 状态码说明代理通道畅通，无需回退
                Err(e @ ureq::Error::Status(..)) => return Err(e),
                Err(_) => invalidate_proxy_cache(),
            }
        }
    }
    let direct = build_direct_agent(Duration::from_secs(10), read_timeout);
    f(&direct)
}

/// 策略：直连优先，传输失败时自动回退系统代理，并按主机记忆有效路由（用于 Navidrome）。
/// 本机与内网地址（localhost / 127.* / 10.* / 172.16-31.* / 192.168.* / *.local）一律仅直连。
pub fn call_direct_then_proxy<T>(
    url: &str,
    read_timeout: Duration,
    f: impl Fn(&ureq::Agent) -> Result<T, ureq::Error>,
) -> Result<T, ureq::Error> {
    let host = extract_host(url);
    if host.is_empty() || is_local_host(&host) {
        return match f(&shared_agent()) {
            Ok(r) => Ok(r),
            Err(e) if is_transport_err(&e) => {
                rebuild_shared_agent();
                f(&build_direct_agent(Duration::from_secs(10), read_timeout))
            }
            Err(e) => Err(e),
        };
    }

    let prefer_proxy = host_prefers_proxy(&host);
    let proxy_url = detect_system_proxy_url();

    if prefer_proxy {
        if let Some(ref pu) = proxy_url {
            if let Some(agent) = proxy_agent_for(pu) {
                match f(&agent) {
                    Ok(r) => return Ok(r),
                    Err(e @ ureq::Error::Status(..)) => return Err(e),
                    Err(_) => {
                        // 代理已关闭或不可用：清除记忆与代理缓存，回退直连
                        invalidate_proxy_cache();
                        set_host_prefers_proxy(&host, false);
                    }
                }
            }
        } else {
            set_host_prefers_proxy(&host, false);
        }
        return f(&build_direct_agent(Duration::from_secs(10), read_timeout));
    }

    // 有系统代理备选时，直连采用较短连接超时（5s），避免不可达海外服干等太久才切代理；
    // 无代理时复用共享直连连接池。
    let direct_res = if proxy_url.is_some() {
        f(&build_direct_agent(Duration::from_secs(5), read_timeout))
    } else {
        f(&shared_agent())
    };
    let direct_err = match direct_res {
        Ok(r) => return Ok(r),
        Err(e @ ureq::Error::Status(..)) => return Err(e),
        Err(e) => {
            rebuild_shared_agent();
            e
        }
    };

    if let Some(ref pu) = proxy_url {
        if let Some(agent) = proxy_agent_for(pu) {
            match f(&agent) {
                Ok(r) => {
                    set_host_prefers_proxy(&host, true);
                    return Ok(r);
                }
                Err(e @ ureq::Error::Status(..)) => {
                    set_host_prefers_proxy(&host, true);
                    return Err(e);
                }
                Err(_) => invalidate_proxy_cache(),
            }
        }
    }
    Err(direct_err)
}

fn host_prefers_proxy(host: &str) -> bool {
    PROXY_PREFERRED_HOSTS
        .read()
        .as_ref()
        .is_some_and(|set| set.contains(host))
}

fn set_host_prefers_proxy(host: &str, prefer: bool) {
    let mut w = PROXY_PREFERRED_HOSTS.write();
    let set = w.get_or_insert_with(HashSet::new);
    if prefer {
        set.insert(host.to_string());
    } else {
        set.remove(host);
    }
}

/// 提取 URL 的主机名（小写、去掉端口与 IPv6 方括号）
fn extract_host(url: &str) -> String {
    let rest = url
        .trim()
        .split_once("://")
        .map(|(_, r)| r)
        .unwrap_or(url.trim());
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(v6) = host_port.strip_prefix('[') {
        v6.split(']').next().unwrap_or("").to_ascii_lowercase()
    } else {
        host_port
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    }
}

/// 判断主机是否为本机或局域网私有地址（绝不走代理）
fn is_local_host(host: &str) -> bool {
    if host == "localhost"
        || host == "::1"
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host.ends_with(".internal")
    {
        return true;
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
            }
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00 // ULA fc00::/7
                    || (v6.segments()[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
            }
        };
    }
    false
}

/// 读取环境变量中的代理配置
fn env_proxy_url() -> Option<String> {
    for k in [
        "ALL_PROXY",
        "all_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(v) = std::env::var(k) {
            let v = v.trim();
            if !v.is_empty() && ureq::Proxy::new(v).is_ok() {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// 读取 Windows「Internet 选项」系统代理（ProxyEnable / ProxyServer）
#[cfg(windows)]
fn windows_system_proxy_url() -> Option<String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };
    const KEY: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut enable: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            KEY,
            w!("ProxyEnable"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut enable as *mut u32 as *mut _),
            Some(&mut size),
        )
        .ok()
        .ok()?;
    }
    if enable == 0 {
        return None;
    }
    let mut buf = [0u16; 1024];
    let mut bytes = (buf.len() * 2) as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            KEY,
            w!("ProxyServer"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut bytes),
        )
        .ok()
        .ok()?;
    }
    let len = (bytes as usize / 2).saturating_sub(1).min(buf.len());
    let s = String::from_utf16_lossy(&buf[..len]);
    parse_windows_proxy_server(&s).filter(|u| ureq::Proxy::new(u).is_ok())
}

/// 解析 Windows `ProxyServer`：`host:port` 或 `http=h:p;https=h:p;socks=h:p`
#[cfg(any(windows, test))]
fn parse_windows_proxy_server(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    if s.contains('=') {
        let mut https = None;
        let mut http = None;
        let mut socks = None;
        for part in s.split(';') {
            if let Some((k, v)) = part.split_once('=') {
                let v = v.trim();
                if v.is_empty() {
                    continue;
                }
                match k.trim().to_ascii_lowercase().as_str() {
                    "https" => https = Some(v.to_string()),
                    "http" => http = Some(v.to_string()),
                    "socks" | "socks5" => socks = Some(v.to_string()),
                    _ => {}
                }
            }
        }
        if let Some(v) = https.or(http) {
            Some(if v.contains("://") {
                v
            } else {
                format!("http://{v}")
            })
        } else if let Some(v) = socks {
            Some(if v.contains("://") {
                v
            } else {
                format!("socks5://{v}")
            })
        } else {
            None
        }
    } else if s.contains("://") {
        Some(s.to_string())
    } else {
        Some(format!("http://{s}"))
    }
}

/// 读取 macOS 系统网络代理（`scutil --proxy`）
#[cfg(target_os = "macos")]
fn macos_system_proxy_url() -> Option<String> {
    let out = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_scutil_proxy(&text).filter(|u| ureq::Proxy::new(u).is_ok())
}

#[cfg(any(target_os = "macos", test))]
fn parse_scutil_proxy(text: &str) -> Option<String> {
    let mut map = std::collections::HashMap::<&str, &str>::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once(':') {
            map.insert(k.trim(), v.trim());
        }
    }
    for (en, host_k, port_k, scheme) in [
        ("HTTPSEnable", "HTTPSProxy", "HTTPSPort", "http"),
        ("HTTPEnable", "HTTPProxy", "HTTPPort", "http"),
        ("SOCKSEnable", "SOCKSProxy", "SOCKSPort", "socks5"),
    ] {
        if map.get(en).copied() == Some("1") {
            let host = map.get(host_k).copied().unwrap_or("");
            let port = map.get(port_k).copied().unwrap_or("");
            if !host.is_empty() && !port.is_empty() && port != "0" {
                return Some(format!("{scheme}://{host}:{port}"));
            }
        }
    }
    None
}

/// 读取 Linux 桌面系统代理（GNOME `gsettings` → KDE `kioslaverc`）
#[cfg(target_os = "linux")]
fn linux_system_proxy_url() -> Option<String> {
    if let Some(u) = gnome_system_proxy().filter(|u| ureq::Proxy::new(u).is_ok()) {
        return Some(u);
    }
    kde_system_proxy().filter(|u| ureq::Proxy::new(u).is_ok())
}

#[cfg(target_os = "linux")]
fn gsettings_get(schema: &str, key: &str) -> Option<String> {
    let out = std::process::Command::new("gsettings")
        .args(["get", schema, key])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Some(s.trim_matches('\'').trim_matches('"').to_string())
}

#[cfg(target_os = "linux")]
fn gnome_system_proxy() -> Option<String> {
    if gsettings_get("org.gnome.system.proxy", "mode")?.as_str() != "manual" {
        return None;
    }
    for (sub, scheme) in [("https", "http"), ("http", "http"), ("socks", "socks5")] {
        let schema = format!("org.gnome.system.proxy.{sub}");
        let host = gsettings_get(&schema, "host").unwrap_or_default();
        let port = gsettings_get(&schema, "port")
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(0);
        if !host.is_empty() && port > 0 {
            return Some(format!("{scheme}://{host}:{port}"));
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn kde_system_proxy() -> Option<String> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config")))?;
    let text = std::fs::read_to_string(base.join("kioslaverc")).ok()?;
    parse_kde_kioslaverc(&text)
}

#[cfg(any(target_os = "linux", test))]
fn parse_kde_kioslaverc(text: &str) -> Option<String> {
    let mut in_section = false;
    let mut proxy_type = None;
    let mut https = None;
    let mut http = None;
    let mut socks = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_section = line.eq_ignore_ascii_case("[Proxy Settings]");
            continue;
        }
        if !in_section {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let v = v.trim();
        match k.trim() {
            "ProxyType" => proxy_type = v.parse::<i32>().ok(),
            "httpsProxy" if !v.is_empty() => https = Some(v.to_string()),
            "httpProxy" if !v.is_empty() => http = Some(v.to_string()),
            "socksProxy" if !v.is_empty() => socks = Some(v.to_string()),
            _ => {}
        }
    }
    if proxy_type != Some(1) {
        return None;
    }
    let normalize = |raw: String, default_scheme: &str| -> Option<String> {
        // KDE 格式常见为 `http://127.0.0.1 7890`（主机与端口以空格分隔）或 `http://127.0.0.1:7890`
        let parts: Vec<&str> = raw.split_whitespace().collect();
        let addr = match parts.as_slice() {
            [h] => (*h).to_string(),
            [h, p] if *p != "0" => format!("{h}:{p}"),
            _ => return None,
        };
        if addr.contains("://") {
            Some(addr)
        } else {
            Some(format!("{default_scheme}://{addr}"))
        }
    };
    https
        .and_then(|v| normalize(v, "http"))
        .or_else(|| http.and_then(|v| normalize(v, "http")))
        .or_else(|| socks.and_then(|v| normalize(v, "socks5")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_proxy_server_formats() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:8080;https=127.0.0.1:8443").as_deref(),
            Some("http://127.0.0.1:8443")
        );
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:10808").as_deref(),
            Some("socks5://127.0.0.1:10808")
        );
        assert_eq!(parse_windows_proxy_server("   "), None);
    }

    #[test]
    fn scutil_proxy_formats() {
        let sample = "\
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
}";
        assert_eq!(
            parse_scutil_proxy(sample).as_deref(),
            Some("http://127.0.0.1:7891")
        );
        let socks_only = "\
<dictionary> {
  HTTPEnable : 0
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : 127.0.0.1
}";
        assert_eq!(
            parse_scutil_proxy(socks_only).as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
        assert_eq!(parse_scutil_proxy("HTTPEnable : 0\n"), None);
    }

    #[test]
    fn kde_kioslaverc_formats() {
        let manual = "\
[Proxy Settings]
ProxyType=1
httpsProxy=http://127.0.0.1 7890
httpProxy=http://127.0.0.1 7890
";
        assert_eq!(
            parse_kde_kioslaverc(manual).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        let disabled = "\
[Proxy Settings]
ProxyType=0
httpsProxy=http://127.0.0.1 7890
";
        assert_eq!(parse_kde_kioslaverc(disabled), None);
    }

    #[test]
    fn local_host_detection() {
        assert!(is_local_host(&extract_host("http://127.0.0.1:4533/rest/ping")));
        assert!(is_local_host(&extract_host("http://localhost:4533")));
        assert!(is_local_host(&extract_host("http://[::1]:4533/rest/ping")));
        assert!(is_local_host(&extract_host("http://192.168.1.10:4533")));
        assert!(is_local_host(&extract_host("http://10.0.0.2:4533")));
        assert!(is_local_host(&extract_host("http://172.16.5.1:4533")));
        assert!(is_local_host(&extract_host("http://nas.local:4533")));
        assert!(!is_local_host(&extract_host("https://demo.navidrome.org/rest/ping")));
        assert!(!is_local_host(&extract_host("https://172.32.0.1:4533")));
    }
}
