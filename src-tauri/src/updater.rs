//! GitHub Release 自动更新。
//!
//! 流程：检查最新 release（按当前平台挑选附件：Windows 找 `*setup*.exe` 安装包，
//! Linux 找 AppImage）→ 前端弹窗展示 markdown 更新说明 → 用户确认后下载安装包
//! （带进度事件，校验大小与 SHA-256）→ 安装并自动重启：
//! - Windows：退出后由分离的 PowerShell 助手静默运行安装包（显式传
//!   `/DIR=<当前安装目录>`，安装位置不变），装完自动重启并清理临时文件；
//! - Linux（AppImage 运行）：下载文件落在当前 .AppImage 同目录，chmod +x 后
//!   原子 rename 覆盖运行中的 AppImage（rename 只替换目录项，旧进程仍持有旧
//!   inode），由分离的 sh 助手等旧进程退出后启动新版本；
//! - Linux（deb 安装）或 release 无本平台附件：应用内安装不可用，
//!   `can_install=false`，前端引导前往 GitHub 发布页手动下载。

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// GitHub 仓库（owner/name），自动更新默认从这里拉取最新 Release。
/// 可用环境变量 RUSTMUSIC_UPDATE_REPO（"owner/name"）覆盖，用于测试/内部渠道发布
const GITHUB_REPO: &str = "LingyunStudio/RustMusic";

fn update_repo() -> String {
    match std::env::var("RUSTMUSIC_UPDATE_REPO") {
        Ok(repo) if repo.contains('/') && !repo.trim().is_empty() => repo.trim().to_string(),
        _ => GITHUB_REPO.to_string(),
    }
}
const UA: &str = "RustMusic-Updater";
/// 下载整体超时兜底：安装包一般 10~20 MB，弱网也足够；卡死连接最终会在此报错
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20 * 60);

static DOWNLOAD_CANCEL: AtomicBool = AtomicBool::new(false);
const MAX_UPDATE_SIZE: u64 = 256 * 1024 * 1024;
static OFFER: parking_lot::Mutex<Option<UpdateInfo>> = parking_lot::Mutex::new(None);
static DOWNLOAD_BUSY: AtomicBool = AtomicBool::new(false);
/// 本进程内最近一次通过 Ed25519 验签的安装包：(规范路径, SHA-256 hex)。
/// install_and_restart 仅允许安装此处登记且落盘哈希未变的文件，阻断任意路径执行与 TOCTOU。
static VERIFIED_INSTALLER: parking_lot::Mutex<Option<(PathBuf, String)>> =
    parking_lot::Mutex::new(None);

pub fn cancel_download() {
    DOWNLOAD_CANCEL.store(true, Ordering::Relaxed);
}

fn sha256_file_hex(path: &Path) -> Result<String, String> {
    use sha2::Digest;
    let mut f = std::fs::File::open(path).map_err(|e| {
        crate::i18n::pick(
            format!("读取安装包失败：{e}"),
            format!("Failed to read installer: {e}"),
        )
    })?;
    let mut hasher = sha2::Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| {
            crate::i18n::pick(
                format!("读取安装包失败：{e}"),
                format!("Failed to read installer: {e}"),
            )
        })?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(any(windows, target_os = "linux"))]
fn verify_before_install(setup: &Path) -> Result<(PathBuf, String), String> {
    let saved = VERIFIED_INSTALLER.lock().clone().ok_or_else(|| {
        crate::i18n::pick(
            "未找到已验签的安装包，请重新下载更新",
            "No verified installer found; please download the update again",
        )
        .to_string()
    })?;
    let canon = std::fs::canonicalize(setup).unwrap_or_else(|_| setup.to_path_buf());
    if canon != saved.0 {
        return Err(crate::i18n::pick(
            "安装包路径未经签名校验，已拒绝执行",
            "Installer path was not verified by signature; execution refused",
        )
        .into());
    }
    let actual = sha256_file_hex(&canon)?;
    if actual != saved.1 {
        return Err(crate::i18n::pick(
            "安装包内容已被篡改（SHA-256 不符），已拒绝执行",
            "Installer file was modified after verification (SHA-256 mismatch); execution refused",
        )
        .into());
    }
    Ok((canon, actual))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// 最新版本号（去掉 tag 前缀 v，如 "0.1.2"）
    pub version: String,
    /// release notes（markdown 原文）
    pub notes: String,
    /// 本平台安装包附件；release 没有本平台附件时为 None
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    /// 附件哈希（GitHub 返回 "sha256:<hex>"；缺省 = 无法校验，仅剩大小检查）
    pub asset_digest: Option<String>,
    /// 签名附件（<安装包>.sig，ed25519）；缺失 = 更新被拒绝（见 download），
    /// 仅当发布流水线签名缺失时才会发生
    pub asset_sig_url: Option<String>,
    pub published_at: String,
    /// 当前安装方式能否应用内自动更新（false → 前端引导前往发布页）
    pub can_install: bool,
}

/// "v0.1.2" / "0.1.2-beta.1" → [0, 1, 2]，无法解析的段按 0 处理
fn version_tuple(v: &str) -> Vec<u64> {
    let v = v.trim().trim_start_matches(|c| c == 'v' || c == 'V');
    let v = v.split(['-', '+']).next().unwrap_or(v);
    v.split('.')
        .map(|p| p.parse::<u64>().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (a, b) = (version_tuple(latest), version_tuple(current));
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    // 主版本号相同时，正式版高于预发布版（如 0.8.0 > 0.8.0-beta.1）
    let latest_pre = latest.trim().split('+').next().unwrap_or("").contains('-');
    let current_pre = current.trim().split('+').next().unwrap_or("").contains('-');
    !latest_pre && current_pre
}

/// 从 release 附件里挑 Windows 安装包：优先 *setup*.exe（Inno 安装包），其次任意 .exe
#[cfg(windows)]
fn pick_setup_asset(assets: &[serde_json::Value]) -> Option<(String, String, u64, Option<String>)> {
    let mut fallback = None;
    for a in assets {
        let (Some(name), Some(url)) = (a["name"].as_str(), a["browser_download_url"].as_str())
        else {
            continue;
        };
        let lower = name.to_lowercase();
        if !lower.ends_with(".exe") {
            continue;
        }
        let item = (
            name.to_string(),
            url.to_string(),
            a["size"].as_u64().unwrap_or(0),
            a["digest"].as_str().map(|s| s.to_string()),
        );
        if lower.contains("setup") {
            return Some(item);
        }
        fallback.get_or_insert(item);
    }
    fallback
}

/// 从 release 附件里挑 Linux AppImage：优先匹配当前架构
///（deb 命名用 amd64/arm64，Rust 的 ARCH 是 x86_64/aarch64，两种都认）
#[cfg(target_os = "linux")]
fn pick_appimage_asset(
    assets: &[serde_json::Value],
) -> Option<(String, String, u64, Option<String>)> {
    let aliases: &[&str] = match std::env::consts::ARCH {
        "x86_64" => &["x86_64", "amd64"],
        "aarch64" => &["aarch64", "arm64"],
        other => &[other],
    };
    let mut fallback = None;
    for a in assets {
        let (Some(name), Some(url)) = (a["name"].as_str(), a["browser_download_url"].as_str())
        else {
            continue;
        };
        let lower = name.to_lowercase();
        if !lower.ends_with(".appimage") {
            continue;
        }
        let item = (
            name.to_string(),
            url.to_string(),
            a["size"].as_u64().unwrap_or(0),
            a["digest"].as_str().map(|s| s.to_string()),
        );
        if aliases.iter().any(|s| lower.contains(s)) {
            return Some(item);
        }
        fallback.get_or_insert(item);
    }
    fallback
}

/// 按当前平台挑选可安装附件；None = release 没有本平台的安装包
#[cfg(windows)]
fn pick_platform_asset(
    assets: &[serde_json::Value],
) -> Option<(String, String, u64, Option<String>)> {
    pick_setup_asset(assets)
}

#[cfg(target_os = "linux")]
fn pick_platform_asset(
    assets: &[serde_json::Value],
) -> Option<(String, String, u64, Option<String>)> {
    pick_appimage_asset(assets)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn pick_platform_asset(_assets: &[serde_json::Value]) -> Option<(String, String, u64, Option<String>)> {
    None
}

/// 当前进程是否以 AppImage 方式运行（AppImage 运行时会注入 APPIMAGE 环境变量，
/// 指向 .AppImage 文件自身；deb/apt 等系统包安装时没有该变量）
#[cfg(target_os = "linux")]
fn running_appimage() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// 当前安装方式是否支持应用内自动更新
#[cfg(windows)]
fn can_install_in_app() -> bool {
    // 便携版只提示到发布页下载 ZIP，避免静默切换成安装版。
    crate::portable::data_dir().is_none()
}

#[cfg(target_os = "linux")]
fn can_install_in_app() -> bool {
    running_appimage().is_some()
}

#[cfg(not(any(windows, target_os = "linux")))]
fn can_install_in_app() -> bool {
    false
}

/// GitHub 访问：优先走操作系统代理（Windows 注册表 / macOS scutil / Linux GNOME·KDE·环境变量），
/// 代理不可用或未开代理时自动直连（见 `crate::net::call_proxy_then_direct`）。
fn github_call(
    f: impl Fn(&ureq::Agent) -> Result<ureq::Response, ureq::Error>,
) -> Result<ureq::Response, ureq::Error> {
    crate::net::call_proxy_then_direct(Duration::from_secs(30), f)
}

/// 查询 GitHub 最新 release；有更新返回安装包信息，已是最新返回 None
pub fn fetch_latest(current_version: &str) -> Result<Option<UpdateInfo>, String> {
    let url = format!("https://api.github.com/repos/{}/releases/latest", update_repo());
    let resp = github_call(|a| {
        a.get(&url)
            .set("User-Agent", UA)
            .set("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(12))
            .call()
    })
        .map_err(|e| match e {
            ureq::Error::Status(404, _) => crate::i18n::pick(
                "仓库还没有发布版本",
                "No releases published in repository yet",
            )
            .to_string(),
            ureq::Error::Status(code, _) => crate::i18n::pick(
                format!("GitHub 返回状态 {code}"),
                format!("GitHub returned status {code}"),
            ),
            other => crate::i18n::pick(
                format!("无法连接 GitHub：{other}"),
                format!("Failed to connect to GitHub: {other}"),
            ),
        })?;
    let release: serde_json::Value = resp.into_json().map_err(|e| {
        crate::i18n::pick(
            format!("解析发布信息失败：{e}"),
            format!("Failed to parse release info: {e}"),
        )
    })?;

    let tag = release["tag_name"].as_str().unwrap_or_default();
    if tag.is_empty() {
        return Err(crate::i18n::pick(
            "仓库还没有发布版本",
            "No releases published in repository yet",
        )
        .into());
    }
    if !is_newer(tag, current_version) {
        return Ok(None);
    }
    let assets = release["assets"].as_array().ok_or_else(|| {
        crate::i18n::pick(
            "发布信息缺少附件",
            "Release info is missing assets",
        )
        .to_string()
    })?;
    let asset = pick_platform_asset(&assets);
    let (asset_name, asset_url, asset_size, asset_digest) = match asset {
        Some((name, url, size, digest)) => (Some(name), Some(url), size, digest),
        None => (None, None, 0, None),
    };
    // 签名附件：<安装包名>.sig（发布流水线自动生成）
    let asset_sig_url = asset_name.as_ref().and_then(|n| {
        let sig_name = format!("{n}.sig");
        assets.iter().find_map(|a| {
            (a["name"].as_str() == Some(sig_name.as_str()))
                .then(|| a["browser_download_url"].as_str().map(|s| s.to_string()))
                .flatten()
        })
    });
    // 没有本平台附件或缺少 .sig 签名时也提示新版本，但关闭应用内直装，由前端引导去发布页手动下载
    let can_install = asset_url.is_some() && asset_sig_url.is_some() && can_install_in_app();

    let offer = UpdateInfo {
        version: tag
            .trim()
            .trim_start_matches(|c| c == 'v' || c == 'V')
            .to_string(),
        notes: release["body"].as_str().unwrap_or_default().to_string(),
        asset_name,
        asset_url,
        asset_size,
        asset_digest,
        asset_sig_url,
        published_at: release["published_at"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        can_install,
    };
    *OFFER.lock() = Some(offer.clone());
    Ok(Some(offer))
}

/// 下载目标目录：AppImage 运行时必须与当前 .AppImage 同目录——原地替换依赖
/// 同一文件系统内的原子 rename，跨文件系统（如 /tmp）会 EXDEV 失败；其余用系统临时目录
fn download_dir() -> PathBuf {
    #[cfg(target_os = "linux")]
    if let Some(dir) = running_appimage().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
        return dir;
    }
    std::env::temp_dir()
}

/// 下载安装包到下载目录，期间通过 `update://progress` 事件上报进度。
/// 更新包 ed25519 验签公钥（hex）。私钥由发布方离线保管
///（installer/signing.key，不入库），发布流水线对安装包签名并随附件上传
///（<安装包名>.sig）。公钥内置使更新校验不依赖 GitHub 的可信度：
/// 发布账号被盗也只能推送会被验签拒绝的文件
const UPDATE_PUBKEY: &str = "cd75f7f605c81473c5096f4da54436782bb9531f678984637ab7d99c79fd0033";

/// 校验下载文件的 ed25519 签名（sig 为 64 字节签名 hex）
fn verify_signature(file: &std::path::Path, sig_hex: &str, pubkey_hex: &str) -> Result<(), String> {
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    let mut pk = [0u8; 32];
    hex::decode_to_slice(pubkey_hex, &mut pk).map_err(|_| {
        crate::i18n::pick("内置公钥格式错误", "Invalid built-in public key format").to_string()
    })?;
    let vk = VerifyingKey::from_bytes(&pk).map_err(|_| {
        crate::i18n::pick("内置公钥无效", "Invalid built-in public key").to_string()
    })?;
    let sig_bytes = hex::decode(sig_hex.trim())
        .map_err(|_| crate::i18n::pick("签名格式错误", "Invalid signature format").to_string())?;
    let sig = Signature::from_slice(&sig_bytes)
        .map_err(|_| crate::i18n::pick("签名格式错误", "Invalid signature format").to_string())?;
    let data = std::fs::read(file).map_err(|e| {
        crate::i18n::pick(
            format!("读取安装包失败: {e}"),
            format!("Failed to read installer package: {e}"),
        )
    })?;
    vk.verify(&data, &sig).map_err(|_| {
        crate::i18n::pick(
            "更新包签名校验失败，已删除下载文件",
            "Update signature verification failed; downloaded file deleted",
        )
        .to_string()
    })
}

/// 返回下载文件的完整路径。校验链：大小一致 → SHA-256（GitHub 附件
/// digest，形如 "sha256:<hex>"，防传输损坏）→ ed25519 签名（公钥内置，
/// 防发布源被冒充）——全部通过才允许进入静默安装，任一不符即删除下载文件
pub fn download(
    app: &AppHandle,
    url: &str,
    name: &str,
    expected_size: u64,
    expected_digest: Option<&str>,
    sig_url: Option<&str>,
) -> Result<PathBuf, String> {
    use sha2::Digest as _;
    let prefix = format!("https://github.com/{}/releases/download/", update_repo());
    let has_release_prefix = |target: &str| {
        target
            .get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(&prefix))
    };
    if sig_url.is_none() {
        return Err(crate::i18n::pick(
            "更新包未签名，已取消安装；请前往发布页手动下载",
            "Update package is unsigned, install canceled; please download manually from releases",
        )
        .into());
    }
    let matches_offer = OFFER.lock().as_ref().is_some_and(|o| {
        o.can_install
            && o.asset_url.as_deref() == Some(url)
            && o.asset_name.as_deref() == Some(name)
            && o.asset_digest.as_deref() == expected_digest
            && o.asset_size == expected_size
            && o.asset_sig_url.as_deref() == sig_url
    });
    if !matches_offer
        || !has_release_prefix(url)
        || !sig_url.is_some_and(has_release_prefix)
        || expected_size > MAX_UPDATE_SIZE
    {
        return Err(crate::i18n::pick(
            "请重新检查更新，下载信息无效",
            "Invalid update offer, check again",
        )
        .into());
    }
    if DOWNLOAD_BUSY.swap(true, Ordering::SeqCst) {
        return Err(crate::i18n::pick("已有更新正在下载中", "An update download is already in progress").into());
    }
    struct BusyGuard;
    impl Drop for BusyGuard {
        fn drop(&mut self) {
            DOWNLOAD_BUSY.store(false, Ordering::SeqCst);
        }
    }
    let _busy_guard = BusyGuard;

    DOWNLOAD_CANCEL.store(false, Ordering::Relaxed);
    // 附件名固定为 RustMusic_*-setup.exe，仅允许常规文件名字符，避免拼进脚本出问题
    let safe_name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '(' | ')'))
        .collect();
    if safe_name.is_empty() {
        return Err(crate::i18n::pick(
            "安装包文件名无效",
            "Invalid installer filename",
        )
        .into());
    }
    // 临时文件名带进程号：固定可预测的路径可能被其它用户预创建/替换
    //（SHA-256 校验是第二道防线，不能当第一道）
    let path = download_dir().join(format!("{}-{safe_name}", std::process::id()));

    let resp = github_call(|a| {
        a.get(url)
            .set("User-Agent", UA)
            .timeout(DOWNLOAD_TIMEOUT)
            .call()
    })
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => crate::i18n::pick(
                format!("下载失败（HTTP {code}）"),
                format!("Download failed (HTTP {code})"),
            ),
            other => crate::i18n::pick(
                format!("下载失败：{other}"),
                format!("Download failed: {other}"),
            ),
        })?;
    let total = resp
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(expected_size);

    if total > MAX_UPDATE_SIZE || (expected_size > 0 && total != expected_size) {
        return Err(crate::i18n::pick("更新包大小异常", "Unexpected installer size").into());
    }
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(&path).map_err(|e| {
        crate::i18n::pick(
            format!("无法写入下载目录：{e}"),
            format!("Cannot write to download directory: {e}"),
        )
    })?;

    let mut buf = [0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut hasher = sha2::Sha256::new();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    loop {
        if DOWNLOAD_CANCEL.load(Ordering::Relaxed) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(crate::i18n::pick("已取消下载", "Download canceled").into());
        }
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if received + n as u64 > MAX_UPDATE_SIZE
                    || (total > 0 && received + n as u64 > total)
                {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(
                        crate::i18n::pick("更新包过大", "Installer exceeds size limit").into(),
                    );
                }
                hasher.update(&buf[..n]);
                if let Err(e) = file.write_all(&buf[..n]) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(crate::i18n::pick(
                        format!("写入安装包失败：{e}"),
                        format!("Failed to write installer: {e}"),
                    ));
                }
                received += n as u64;
                if last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    let _ = app.emit(
                        "update://progress",
                        serde_json::json!({ "received": received, "total": total }),
                    );
                }
            }
            Err(e) => {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(crate::i18n::pick(
                    format!("下载中断：{e}"),
                    format!("Download interrupted: {e}"),
                ));
            }
        }
    }
    if let Err(e) = file.flush() {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return Err(crate::i18n::pick(
            format!("写入安装包失败：{e}"),
            format!("Failed to write installer: {e}"),
        ));
    }
    drop(file);

    if total > 0 && received != total {
        let _ = std::fs::remove_file(&path);
        return Err(crate::i18n::pick("下载不完整，请重试", "Incomplete download, please retry").into());
    }
    let actual_sha256 = hex::encode(hasher.finalize());
    if let Some(d) = expected_digest {
        let expected = d.trim().to_lowercase();
        let expected = expected.strip_prefix("sha256:").unwrap_or(&expected);
        if !expected.is_empty() && actual_sha256 != expected {
            let _ = std::fs::remove_file(&path);
            return Err(crate::i18n::pick(
                "安装包校验失败（SHA-256 不符），已删除下载文件",
                "Package verification failed (SHA-256 mismatch); file deleted",
            )
            .into());
        }
    }
    // 签名校验：正常发布必有 <安装包>.sig 附件（build.ps1 自动签名）；
    // 缺失视为发布异常，拒绝安装（fail-closed）
    match sig_url {
        Some(u) => {
            let sig_res = github_call(|a| {
                a.get(u)
                    .set("User-Agent", UA)
                    .timeout(Duration::from_secs(20))
                    .call()
            })
            .map_err(|e| {
                crate::i18n::pick(
                    format!("下载更新包签名失败：{e}"),
                    format!("Failed to download update signature: {e}"),
                )
            })
            .and_then(|resp| {
                let mut sig = String::new();
                resp.into_reader()
                    .take(4097)
                    .read_to_string(&mut sig)
                    .map_err(|e| {
                        crate::i18n::pick(
                            format!("读取更新包签名失败：{e}"),
                            format!("Failed to read update signature: {e}"),
                        )
                    })?;
                if sig.len() > 4096 {
                    return Err(
                        crate::i18n::pick("更新包签名过大", "Update signature too large").into(),
                    );
                }
                Ok(sig)
            });
            let sig = match sig_res {
                Ok(s) => s,
                Err(e) => {
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
            };
            if let Err(e) = verify_signature(&path, &sig, UPDATE_PUBKEY) {
                let _ = std::fs::remove_file(&path);
                return Err(e);
            }
        }
        None => {
            let _ = std::fs::remove_file(&path);
            return Err(crate::i18n::pick(
                "更新包未签名，已取消安装；请前往发布页手动下载",
                "Update package is unsigned, install canceled; please download manually from releases",
            )
            .into());
        }
    }
    let canon = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    if DOWNLOAD_CANCEL.load(Ordering::Acquire) {
        let _ = std::fs::remove_file(&path);
        return Err(crate::i18n::pick("已取消下载", "Download canceled").into());
    }
    *VERIFIED_INSTALLER.lock() = Some((canon, actual_sha256));
    Ok(path)
}

#[cfg(windows)]
const UPDATE_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$old = Get-Process -Id ([int]$env:RUSTMUSIC_PID) -ErrorAction SilentlyContinue
if ($old -and -not $old.WaitForExit(30000)) { exit 1 }
$setup = $env:RUSTMUSIC_INSTALLER
$dir = $env:RUSTMUSIC_APP_DIR
$exe = $env:RUSTMUSIC_APP_EXE
$actualHash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
if (-not $actualHash -or $actualHash -ne $env:RUSTMUSIC_INSTALLER_HASH) {
    Remove-Item -LiteralPath $PSCommandPath -Force
    exit 1
}
if ($dir.EndsWith('\')) { $dir += '.' }
$install = Start-Process -FilePath $setup -ArgumentList @('/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES',('/DIR="' + $dir + '"')) -Wait -PassThru -WindowStyle Hidden
if (-not $install -or $install.ExitCode -ne 0) {
    # Preserve the verified installer for a manual retry.
    Remove-Item -LiteralPath $PSCommandPath -Force
    exit 1
}
Start-Sleep -Milliseconds 500
Start-Process -FilePath $exe
Start-Sleep -Seconds 2
Remove-Item -LiteralPath $setup -Force
Remove-Item -LiteralPath $PSCommandPath -Force
"#;

/// 安装并重启：
/// 1. 写出 PowerShell 助手脚本（UTF-8 BOM，中文路径可安全表示）并分离启动；
/// 2. 助手静默运行安装包，`/DIR` 显式指定为当前安装目录 → 位置不变；
/// 3. 安装进程结束后重启应用，最后清理临时文件。用户取消 UAC 时也会重启旧版本。
#[cfg(windows)]
pub fn install_and_restart(app: &AppHandle, setup: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| {
        crate::i18n::pick(
            format!("获取程序路径失败：{e}"),
            format!("Failed to get executable path: {e}"),
        )
    })?;
    let dir = exe.parent().ok_or_else(|| {
        crate::i18n::pick("获取安装目录失败", "Failed to get install directory").to_string()
    })?;
    let (verified_setup, verified_sha256) = verify_before_install(setup)?;
    if !verified_setup.is_file() {
        return Err(crate::i18n::pick(
            "安装包不存在，请重新下载",
            "Installer file not found; please download again",
        )
        .into());
    }

    let setup_norm = crate::fs_util::norm_path(&verified_setup);
    let script = UPDATE_SCRIPT;
    let script_path =
        std::env::temp_dir().join(format!("rustmusic-update-{}.ps1", std::process::id()));
    std::fs::write(&script_path, format!("\u{feff}{script}")).map_err(|e| {
        crate::i18n::pick(
            format!("写入更新脚本失败：{e}"),
            format!("Failed to write update script: {e}"),
        )
    })?;

    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if let Err(e) = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .env("RUSTMUSIC_PID", std::process::id().to_string())
        .env("RUSTMUSIC_INSTALLER", setup_norm)
        .env("RUSTMUSIC_APP_DIR", crate::fs_util::norm_path(dir))
        .env("RUSTMUSIC_APP_EXE", crate::fs_util::norm_path(&exe))
        .env("RUSTMUSIC_INSTALLER_HASH", verified_sha256)
        .arg(&script_path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
    {
        let _ = std::fs::remove_file(&script_path);
        return Err(crate::i18n::pick(
            format!("启动更新程序失败：{e}"),
            format!("Failed to launch updater: {e}"),
        ));
    }

    // 助手已分离接管后续流程，稍后退出本进程（给前端留出展示状态的时间）
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        handle.exit(0);
    });
    Ok(())
}

/// Linux（AppImage 运行）：原地替换更新。下载文件与当前 .AppImage 同目录，
/// chmod +x 后原子 rename 覆盖运行中的 AppImage（rename 只替换目录项，旧进程
/// 仍持有旧 inode，运行不受影响），再由分离的 sh 助手等本进程退出后启动新版本。
/// 启动新版本前清掉 AppImage 运行时注入的环境变量（APPDIR/LD_LIBRARY_PATH 等
/// 指向旧挂载点，会随旧进程退出而失效）。
/// deb 等系统包安装方式需要 root 权限装包，应用内自动更新不可用。
#[cfg(target_os = "linux")]
pub fn install_and_restart(app: &AppHandle, setup: &Path) -> Result<(), String> {
    use std::os::unix::{fs::PermissionsExt, process::CommandExt};

    let Some(appimage) = running_appimage() else {
        return Err(crate::i18n::pick(
            "当前安装方式（deb）不支持应用内自动更新，请到 GitHub 发布页下载新版本",
            "In-app updates are not supported for .deb packages; please download the new release from GitHub",
        )
        .into());
    };
    let (verified_setup, _) = verify_before_install(setup)?;
    if !verified_setup.is_file() {
        return Err(crate::i18n::pick(
            "安装包不存在，请重新下载",
            "Installer file not found; please download again",
        )
        .into());
    }
    std::fs::set_permissions(&verified_setup, std::fs::Permissions::from_mode(0o755)).map_err(
        |e| {
            crate::i18n::pick(
                format!("设置安装包执行权限失败：{e}"),
                format!("Failed to set installer permissions: {e}"),
            )
        },
    )?;
    let parent = appimage.parent().ok_or("Invalid AppImage path")?;
    let rollback = tempfile::Builder::new()
        .prefix(".rustmusic-update-")
        .tempdir_in(parent)
        .map_err(|e| e.to_string())?;
    let previous = rollback.path().join("previous.AppImage");
    if std::fs::hard_link(&appimage, &previous).is_err() {
        std::fs::copy(&appimage, &previous).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&verified_setup, &appimage).map_err(|e| {
        crate::i18n::pick(
            format!("替换 AppImage 失败（所在目录可能不可写）：{e}"),
            format!("Failed to replace AppImage (directory may be read-only): {e}"),
        )
    })?;

    // 分离助手：独立进程组（不随终端 SIGHUP 退出），等旧进程结束后 exec 新版本，
    // 避免新旧实例短暂并行争抢数据库/音频设备
    let helper = format!(
        r#"while kill -0 {pid} 2>/dev/null; do sleep 0.2; done
"$1" &
child=$!
sleep 5
if ! kill -0 "$child" 2>/dev/null && ! wait "$child"; then
    mv -f -- "$2" "$1" && rmdir -- "$3" && exec "$1"
else
    rm -f -- "$2" && rmdir -- "$3"
fi"#,
        pid = std::process::id()
    );
    let dir = appimage.parent().map(|p| p.to_path_buf());
    let mut cmd = std::process::Command::new("sh");
    cmd.arg("-c")
        .arg(&helper)
        .arg(&appimage) // $0
        .arg(&appimage) // $1，exec 的目标
        .arg(&previous)
        .arg(rollback.path())
        .process_group(0)
        .stdin(std::process::Stdio::null())
        .env_remove("APPDIR")
        .env_remove("OWD")
        .env_remove("LD_LIBRARY_PATH");
    if let Some(d) = &dir {
        cmd.current_dir(d);
    }
    if let Err(e) = cmd.spawn() {
        if std::fs::rename(&previous, &appimage).is_err() {
            let backup = rollback.keep();
            return Err(format!("{e} (backup: {})", backup.display()));
        }
        return Err(e.to_string());
    }
    // The detached helper owns the rollback copy until startup is confirmed.
    let _ = rollback.keep();
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        handle.exit(0);
    });
    Ok(())
}

/// 其它平台（如 macOS）：应用内自动安装不可用，前端引导前往发布页
#[cfg(not(any(windows, target_os = "linux")))]
pub fn install_and_restart(_app: &AppHandle, _setup: &Path) -> Result<(), String> {
    Err(crate::i18n::pick(
        "当前平台暂不支持应用内自动安装，请到 GitHub 发布页下载新版本",
        "In-app updates are not supported on this platform; please download from GitHub releases",
    )
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_compare() {
        assert!(is_newer("0.1.2", "0.1.1"));
        assert!(is_newer("v0.2.0", "0.1.1"));
        assert!(is_newer("0.2", "0.1.9"));
        assert!(is_newer("0.1.2.0", "0.1.1"));
        assert!(!is_newer("0.1.1", "0.1.1"));
        assert!(!is_newer("v0.1.1", "0.1.1"));
        assert!(!is_newer("0.1.0", "0.1.1"));
        assert!(!is_newer("0.1.1-beta.1", "0.1.1"));
    }

    #[test]
    fn version_tuple_parses() {
        assert_eq!(version_tuple("v0.1.2"), vec![0, 1, 2]);
        assert_eq!(version_tuple("0.1.2-beta.1"), vec![0, 1, 2]);
        assert_eq!(version_tuple(" 1.2 "), vec![1, 2]);
    }

    /// 走真实 GitHub API 的集成验证：需要网络，手动 `cargo test -- --ignored` 运行。
    /// 设置 RUSTMUSIC_UPDATE_REPO 后也会对测试仓库生效（发布测试版时验证整条链路用）
    #[test]
    fn signature_roundtrip_and_tamper() {
        use ed25519_dalek::{Signer, SigningKey};
        let dir = std::env::temp_dir().join(format!("rustmusic-sigtest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("asset.bin");
        let payload = b"rustmusic update payload";
        std::fs::write(&file, payload).unwrap();
        let sk = SigningKey::from_bytes(&[0x42u8; 32]);
        let sig = hex::encode(sk.sign(payload).to_bytes());
        let pk = hex::encode(sk.verifying_key().to_bytes());
        assert!(verify_signature(&file, &sig, &pk).is_ok());
        // 内容篡改后必须失败
        std::fs::write(&file, b"tampered payload").unwrap();
        assert!(verify_signature(&file, &sig, &pk).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn fetch_latest_against_github() {
        let repo = update_repo();
        // 以很旧的版本查询：必然有更新，附件按平台挑选
        let info = fetch_latest("0.0.1").unwrap().expect("应有更新");
        assert!(is_newer(&info.version, "0.0.1"));
        if cfg!(windows) {
            assert!(info.can_install);
            assert!(info
                .asset_name
                .as_deref()
                .unwrap_or_default()
                .to_lowercase()
                .contains("setup"));
            assert!(info.asset_size > 0);
            assert!(info
                .asset_url
                .as_deref()
                .unwrap_or_default()
                .contains(&format!("github.com/{repo}/releases/download")));
        } else {
            // 非 Windows：能否应用内更新取决于安装方式（AppImage 可以），
            // 有 AppImage 附件时应命中，没有时只提示、引导去发布页
            let is_appimage = std::env::var_os("APPIMAGE").is_some();
            assert_eq!(info.can_install, is_appimage && info.asset_url.is_some());
            if let Some(name) = &info.asset_name {
                assert!(name.to_lowercase().ends_with(".appimage"));
                assert!(info.asset_size > 0);
                assert!(info
                    .asset_url
                    .as_deref()
                    .unwrap_or_default()
                    .contains(&format!("github.com/{repo}/releases/download")));
            }
        }

        // 以当前版本查询：除非仓库又发了更新，否则应为 None；若返回了则其版本必须更新
        let current = env!("CARGO_PKG_VERSION");
        if let Some(info) = fetch_latest(current).unwrap() {
            assert!(is_newer(&info.version, current));
        }
    }

    /// 仓库覆盖：非法值（无 owner/name 结构）回退默认仓库
    #[test]
    fn update_repo_override() {
        std::env::remove_var("RUSTMUSIC_UPDATE_REPO");
        assert_eq!(update_repo(), GITHUB_REPO);
        std::env::set_var("RUSTMUSIC_UPDATE_REPO", " someone/Fork-Music ");
        assert_eq!(update_repo(), "someone/Fork-Music");
        std::env::set_var("RUSTMUSIC_UPDATE_REPO", "invalid-no-slash");
        assert_eq!(update_repo(), GITHUB_REPO);
        std::env::remove_var("RUSTMUSIC_UPDATE_REPO");
    }

    /// AppImage 附件挑选：跳过非 AppImage，优先命中当前架构（amd64/x86_64、arm64/aarch64 别名互认）
    #[test]
    #[cfg(target_os = "linux")]
    fn appimage_pick_prefers_current_arch() {
        use serde_json::json;
        let assets = vec![
            json!({"name": "RustMusic_0.1.2_arm64.AppImage", "size": 1,
                   "browser_download_url": "https://example.com/arm64.AppImage"}),
            json!({"name": "RustMusic_0.1.2_amd64.AppImage", "size": 2,
                   "browser_download_url": "https://example.com/amd64.AppImage"}),
            json!({"name": "RustMusic_0.1.2_amd64.deb", "size": 3,
                   "browser_download_url": "https://example.com/amd64.deb"}),
        ];
        // 期望值随构建架构变化：arm64 runner 上应命中 arm64 附件
        let (want_name, want_size) = match std::env::consts::ARCH {
            "aarch64" => ("arm64.AppImage", 1),
            _ => ("amd64.AppImage", 2),
        };
        let (name, url, size, _) = pick_appimage_asset(&assets).expect("应选中 AppImage");
        assert!(name.ends_with(want_name), "选中了 {name}，期望 {want_name}");
        assert_eq!(size, want_size);
        assert!(url.ends_with(".AppImage"));

        // 当前架构的附件缺席时回退到任意 AppImage
        let only_arm = vec![assets[0].clone()];
        let (name, _, _, _) = pick_appimage_asset(&only_arm).expect("应回退到 arm64 附件");
        assert!(name.contains("arm64"));

        assert!(pick_appimage_asset(&[assets[2].clone()]).is_none());
    }

    /// Windows 附件挑选：优先 *setup*.exe，忽略 .msi 等其它格式
    #[test]
    #[cfg(windows)]
    fn setup_pick_prefers_setup_exe() {
        use serde_json::json;
        let assets = vec![
            json!({"name": "RustMusic_1.0.1_x64-portable.zip", "size": 4,
                   "browser_download_url": "https://example.com/portable.zip"}),
            json!({"name": "RustMusic_0.1.2_x64_en-US.msi", "size": 3,
                   "browser_download_url": "https://example.com/a.msi"}),
            json!({"name": "RustMusic_0.1.2_x64-setup.exe", "size": 2,
                   "browser_download_url": "https://example.com/setup.exe"}),
        ];
        let (name, _, size, _) = pick_setup_asset(&assets).expect("应选中 setup.exe");
        assert!(name.ends_with("-setup.exe"));
        assert_eq!(size, 2);
    }

    #[test]
    #[cfg(windows)]
    fn script_takes_paths_as_data() {
        assert!(UPDATE_SCRIPT.contains("$env:RUSTMUSIC_APP_DIR"));
        assert!(UPDATE_SCRIPT.contains("Get-FileHash -LiteralPath $setup"));
        assert!(UPDATE_SCRIPT.contains("$install.ExitCode -ne 0"));
        assert!(UPDATE_SCRIPT.contains("$dir += '.'"));
    }
}
