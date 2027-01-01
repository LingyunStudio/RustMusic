//! 在线音源缓存与边下边播：缓存键设计、下载编排（进度事件/流式供数/LRU 清理）。
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use lofty::prelude::*;
use tauri::{AppHandle, Emitter, Manager};

use super::{Engine, TrackInfo};

// 仅保存文件名，按前缀查找候选后再验证其大小。不会把音频内容常驻内存。
#[derive(Default)]
pub(super) struct AudioIndex(std::collections::BTreeSet<String>);

impl AudioIndex {
    fn scan(dir: &Path) -> std::io::Result<Self> {
        let mut index = Self::default();
        for entry in std::fs::read_dir(dir)?.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            let Some((_, ext)) = name.rsplit_once('.') else { continue };
            if !ext.eq_ignore_ascii_case("part") && !ext.eq_ignore_ascii_case("rm_migrating") {
                index.0.insert(name);
            }
        }
        Ok(index)
    }
}

fn audio_id(kind: &str, id: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(format!("{kind}\0{id}")))
}

// Encode the actual delivered quality losslessly, including non-ASCII labels.
fn quality_suffix(label: Option<&str>) -> String {
    label
        .filter(|s| !s.is_empty())
        .map(|s| hex::encode(&s.as_bytes()[..s.len().min(48)]))
        .unwrap_or_else(|| "00".to_owned())
}

fn decode_label(encoded: &str) -> Option<String> {
    String::from_utf8(hex::decode(encoded).ok()?).ok()
}

impl Engine {
    pub fn cache_root(&self) -> PathBuf {
        self.downloads_dir
            .read()
            .parent()
            .expect("managed downloads path")
            .to_owned()
    }

    // ---------- 在线音源 ----------

    /// 稳定的缓存键：网易云/QQ 的 CDN 直链每次请求都带新的签名参数，
    /// 按 URL 哈希命名会导致同一首歌每次播放都重新下载；
    /// 因此用歌曲 ID + 实际音质做键（同一首歌同一音质只缓存一份）。
    /// 返回 (缓存键, 扩展名)。ext 用于从 URL 提前确定文件扩展名。
    fn cache_key_for(&self, url: &str, info: &TrackInfo) -> (String, String) {
        let ext = url
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .rsplit('.')
            .next()
            .map(|e| e.to_lowercase())
            .filter(|e| {
                matches!(
                    e.as_str(),
                    "mp3" | "flac" | "wav" | "ogg" | "oga" | "m4a" | "aac" | "mp4" | "m4b" | "m4s"
                )
            })
            .unwrap_or_else(|| "bin".into());
        let raw = match info.kind.as_str() {
            "netease" => info.nid.map(|id| id.to_string()),
            "kugou" => info.kgid.clone(),
            "qq" | "bilibili" | "navidrome" => info.qid.clone(),
            _ => None,
        };
        let id = audio_id(&info.kind, raw.as_deref().unwrap_or(url));
        let q = quality_suffix(info.quality.as_deref());
        (format!("{id}-{q}"), ext)
    }

    fn cache_path_for(&self, key: &str, ext: &str) -> PathBuf {
        self.downloads_dir.read().join(format!("{key}.{ext}"))
    }

    /// 查找已完整落盘的在线曲目音频缓存（供后台免唤醒预载续播复用）：
    /// Preload only the requested tier. Unknown tiers require normal provider resolution.
    pub fn find_cached_online_file(
        &self,
        kind: &str,
        raw_id: &str,
        requested: &str,
    ) -> Option<(PathBuf, Option<String>)> {
        let dir = self.downloads_dir.read();
        let mut index = self.cache_index.lock();
        if index.is_none() {
            *index = Some(AudioIndex::scan(&dir).ok()?);
        }
        let prefix = format!("{}-", audio_id(kind, raw_id));
        let rank = crate::commands::quality::quality_key_rank(requested);
        let idx = index.as_ref()?;
        idx.0
            .range(prefix.clone()..)
            .take_while(|n| n.starts_with(&prefix))
            .find_map(|name| {
                if !crate::cache_dir::audio_name(name, false) {
                    return None;
                }
                let code = name.strip_prefix(&prefix)?.split_once('.')?.0;
                let label = decode_label(code)?;
                if matches!(kind, "netease" | "qq" | "kugou")
                    && (rank == 0 || crate::commands::quality::quality_label_rank(&label) != rank)
                {
                    return None;
                }
                let path = dir.join(name);
                path.symlink_metadata()
                    .ok()
                    .filter(|m| m.is_file() && m.len() > 0)?;
                Some((path, (code != "00").then_some(label)))
            })
    }

    fn update_index(&self, path: &Path, add: bool) {
        let dir = self.downloads_dir.read();
        if path.parent() != Some(dir.as_path()) {
            return;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else { return };
        if let Some(index) = self.cache_index.lock().as_mut() {
            if add {
                index.0.insert(name.to_owned());
            } else {
                index.0.remove(name);
            }
        }
    }

    /// 运行时热切换音频缓存目录（迁移完成后调用，无需重启）
    pub fn set_downloads_dir(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        let old = std::mem::replace(&mut *self.downloads_dir.write(), dir.clone());
        if let Some(track) = self.current.write().as_mut() {
            if let Ok(name) = std::path::Path::new(&track.path).strip_prefix(&old) {
                let moved = dir.join(name);
                if moved.is_file() {
                    track.path = moved.to_string_lossy().into_owned();
                }
            }
        }
        *self.cache_index.lock() = None;
    }

    /// 播放在线音源：有缓存直接播放，否则后台下载（带进度事件）完成后自动播放。
    /// 下载完成后按缓存上限做 LRU 清理。
    pub fn play_url(
        self: &Arc<Self>,
        request_id: u64,
        url: String,
        info: TrackInfo,
        media_mid: String,
        vip: bool,
    ) -> Result<(), String> {
        self.check_request(request_id)?;
        let url = url.trim().to_string();
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(crate::i18n::pick(
                "音源地址必须以 http:// 或 https:// 开头",
                "Source URL must start with http:// or https://",
            )
            .into());
        }
        if url.contains(".m3u8") {
            return Err(crate::i18n::pick(
                "暂不支持 m3u8/HLS 流，请使用音频文件直链",
                "m3u8/HLS streams are not supported yet; use a direct audio URL",
            )
            .into());
        }
        let record = {
            let app = self.app.clone();
            let meta = info.clone();
            move || {
                crate::commands::record_online_play(
                    &app.state::<crate::AppState>(),
                    &meta,
                    &media_mid,
                    vip,
                );
            }
        };
        let (key, ext) = self.cache_key_for(&url, &info);
        let cache = self.cache_path_for(&key, &ext);
        if !cache.parent().is_some_and(crate::cache_dir::managed) {
            return Err(crate::i18n::pick(
                "缓存目录不可用，请重新选择",
                "Cache directory unavailable",
            )
            .into());
        }
        let replay = self
            .active_streaming
            .read()
            .as_ref()
            .and_then(|(_, active)| {
                let (_, _, done, failed) = active.snapshot();
                (done && !failed && active.dest == cache && active.part.exists())
                    .then(|| active.clone())
            });
        if replay.is_some() {
            let mut info = info;
            info.path = cache.to_string_lossy().into_owned();
            return self.play_requested(request_id, info).inspect(|_| record());
        }
        if cache.symlink_metadata().is_ok_and(|m| m.is_file()) && !super::has_audio_frame(&cache) {
            self.check_request(request_id)?;
            std::fs::remove_file(&cache).map_err(|e| e.to_string())?;
            self.update_index(&cache, false);
        }
        if cache
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            // 命中缓存：更新访问时间（LRU 依据），当前曲目直接播放
            let _ = filetime::set_file_mtime(
                &cache,
                filetime::FileTime::from_system_time(std::time::SystemTime::now()),
            );
            let mut info = info;
            info.path = cache.to_string_lossy().into_owned();
            if info.duration_ms == 0 {
                info.duration_ms = probe_duration(&cache);
            }
            return self.play_requested(request_id, info).inspect(|_| record());
        }
        // 用稳定缓存键 key 登记“用户正在等待播放的目标”：重切回正在下载的同一首歌时
        // 即使服务端签发了新的临时签名直链 url_2 != url_1，仍能准确匹配并触发起播
        {
            let mut intent = self.intent.lock();
            intent.check(request_id)?;
            intent.waiting = Some(key.clone());
        }
        let prebuffer_bytes: u64 = if ext == "flac" || ext == "wav" {
            256 * 1024
        } else {
            // B 站 DASH m4s / MP3 / AAC 等有损流：128KB 已有 5~16 秒音频，首包秒开播
            128 * 1024
        };
        let engine = Arc::clone(self);
        let app = self.app.clone();

        // 在同一把写锁内完成"检查是否已有下载 → 复用或登记新下载"，消除读写锁间隙竞态
        let (shared, existing) = {
            let mut dl = self.downloading.write();
            if let Some(shared) = dl.get(&key) {
                (Arc::clone(shared), true)
            } else {
                if dl.len() >= 6 {
                    return Err(crate::i18n::pick(
                        "正在释放旧下载，请稍后重试",
                        "Too many active downloads, retry shortly",
                    )
                    .into());
                }
                let shared = crate::streaming::StreamingDownload::new(
                    cache.with_extension(format!("{}.{}.part", std::process::id(), request_id)),
                    cache.clone(),
                );
                let weak = Arc::downgrade(self);
                shared.on_rename(move |path| {
                    if let Some(engine) = weak.upgrade() {
                        engine.update_index(&path, true);
                        engine.evict_cache();
                    }
                });
                dl.insert(key.clone(), Arc::clone(&shared));
                (shared, false)
            }
        };

        // 每次点播只等待一次。切回同一首时复用下载，不让旧监视线程反复轮询。
        {
            let engine = Arc::clone(&engine);
            let shared = Arc::clone(&shared);
            let progress_key = key.clone();
            let record = record.clone();
            let key = key.clone();
            let mut info = info.clone();
            info.request_id = Some(request_id);
            info.path = cache.to_string_lossy().into_owned();
            std::thread::spawn(move || {
                let (_, done, failed) = shared.wait_prebuffer(prebuffer_bytes);
                if failed || done || engine.check_request(request_id).is_err() {
                    return;
                }
                if let Ok(mut file) = File::open(&shared.part) {
                    let mut head = [0u8; 8];
                    if file.read_exact(&mut head).is_ok() && head[4..8] == *b"ftyp" {
                        shared.set_mp4(true);
                    }
                } else {
                    return;
                }
                // 完整文件和预缓冲争用同一把切歌锁。锁内认领，失败时交还给完整文件。
                // 探测可能等网络，先准备解码器，提交时才持有切换锁（提交前绝不取消在播读取器）。
                let Ok((source, _)) = Engine::open_stream_source(shared.clone(), 0) else {
                    return;
                };
                let _tx = engine.transition_mu.lock();
                {
                    let mut intent = engine.intent.lock();
                    if intent.latest != request_id || intent.claim(&key).is_none() {
                        return;
                    }
                }
                if let Some((_, old)) = engine
                    .active_streaming
                    .write()
                    .replace((info.path.clone(), shared.clone()))
                {
                    if !Arc::ptr_eq(&old, &shared) {
                        old.cancel_readers();
                    }
                }
                let result = engine.start_prepared_locked(info, Some(source));
                let mut intent = engine.intent.lock();
                if result.is_err() {
                    engine.active_streaming.write().take();
                    if intent.check(request_id).is_ok() {
                        intent.waiting = Some(key);
                        intent.pending = true;
                    }
                } else if intent.check(request_id).is_ok() {
                    intent.pending = false;
                    intent.streaming = true;
                    drop(intent);
                    drop(_tx);
                    record();
                    let _ = engine.app.emit(
                        "download://progress",
                        serde_json::json!({ "url": progress_key, "done": true, "stream": true }),
                    );
                }
            });
        }
        if existing {
            return Ok(());
        }

        std::thread::spawn(move || {
            let result = download_inner(&app, &engine, &key, &url, &cache, &info, Some(&shared));
            if result.is_err() {
                // 取流或创建缓存文件提前失败也必须唤醒预缓冲线程。
                shared.finish(false, 0);
            }
            engine.downloading.write().remove(&key);
            let _tx = engine.transition_mu.lock();
            let waiting = engine.intent.lock().claim(&key);
            let (id, was_streaming, error) = match result {
                Err(error) => {
                    let streaming = engine
                        .active_streaming
                        .read()
                        .as_ref()
                        .is_some_and(|(_, active)| Arc::ptr_eq(active, &shared));
                    let intent = engine.intent.lock();
                    if waiting.is_none() && (!streaming || !intent.streaming) {
                        return;
                    }
                    let id = waiting.unwrap_or(intent.latest);
                    drop(intent);
                    drop(_tx);
                    (id, waiting.is_none(), error)
                }
                Ok(()) => {
                    let mut started = false;
                    let failure = waiting.and_then(|id| {
                        let part = shared.part.clone();
                        let deferred = !cache.exists()
                            && part.exists()
                            && std::fs::rename(&part, &cache).is_err();
                        let probe_path = if deferred { &part } else { &cache };
                        let mut info = info;
                        info.request_id = Some(id);
                        info.path = cache.to_string_lossy().into_owned();
                        if info.duration_ms == 0 {
                            info.duration_ms = probe_duration(probe_path);
                        }
                        engine.check_request(id).ok()?;
                        if deferred {
                            if let Some((_, old)) = engine
                                .active_streaming
                                .write()
                                .replace((info.path.clone(), shared.clone()))
                            {
                                if !Arc::ptr_eq(&old, &shared) {
                                    old.cancel_readers();
                                }
                            }
                        }
                        let result = engine.start_file_locked(info);
                        started = result.is_ok();
                        engine.finish_request(id).ok()?;
                        result.err().map(|error| (id, false, error))
                    });
                    drop(_tx);
                    if started {
                        record();
                    }
                    engine.update_index(&cache, true);
                    engine.evict_cache();
                    let Some(failure) = failure else { return };
                    failure
                }
            };
            if engine.finish_request(id).is_ok() {
                let _ = app.emit(
                    "download://progress",
                    serde_json::json!({ "url": key, "done": true, "stream": true, "error": error }),
                );
                crate::webview_suspend::emit_to_frontend(
                    &app,
                    "player://download-failed",
                    serde_json::json!({
                        "error": error, "wasStreaming": was_streaming, "requestId": id,
                        "seq": engine.play_seq.load(Ordering::Relaxed)
                    }),
                    true,
                );
            }
        });
        Ok(())
    }

    // ---------- 缓存管理 ----------

    /// 缓存目录内所有完整缓存文件（含大小与最后访问时间），仅超限时再排序
    fn cache_entries(&self) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
        let mut out = Vec::new();
        let dir = self.downloads_dir.read().clone();
        {
            for e in crate::cache_dir::entries(&dir, |n| crate::cache_dir::audio_name(n, false)) {
                let p = e.path();
                let Ok(meta) = e.metadata() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                out.push((p, meta.len(), mtime));
            }
        }
        out
    }

    /// 当前缓存占用（字节）与文件数（直接遍历累加，不分配/排序条目列表）
    pub fn cache_usage(&self) -> (u64, u32) {
        let dir = self.downloads_dir.read().clone();
        let rd = crate::cache_dir::entries(&dir, |n| crate::cache_dir::audio_name(n, false));
        let mut total = 0u64;
        let mut count = 0u32;
        for e in rd {
            if let Ok(meta) = e.metadata() {
                if meta.is_file() {
                    total += meta.len();
                    count += 1;
                }
            }
        }
        (total, count)
    }

    /// 强制清理全部缓存（含孤立 .part 临时文件）；正在播放或正在下载的文件跳过。
    /// 返回删除的文件数。
    pub fn clear_cache(&self) -> u32 {
        let playing = self
            .current
            .read()
            .as_ref()
            .map(|c| c.path.clone())
            .unwrap_or_default();
        let active_dl: std::collections::HashSet<PathBuf> = self
            .downloading
            .read()
            .values()
            .map(|s| s.part.clone())
            .collect();
        let active_part = self
            .active_streaming
            .read()
            .as_ref()
            .map(|(_, s)| s.part.clone());
        let mut n = 0u32;
        for (p, _, _) in self.cache_entries() {
            if p.extension().is_some_and(|x| x == "rm_migrating") {
                continue;
            }
            if !playing.is_empty() && p == Path::new(&playing) {
                continue;
            }
            if std::fs::remove_file(&p).is_ok() {
                self.update_index(&p, false);
                n += 1;
            }
        }
        // 同步清掉失败残留的孤立 .part 文件（排除正在下载中的键）
        let dir = self.downloads_dir.read().clone();
        {
            for e in crate::cache_dir::entries(&dir, |n| crate::cache_dir::audio_name(n, true)) {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("part") {
                    continue;
                }
                if active_dl.contains(&p)
                    || active_part.as_ref() == Some(&p)
                    || p == Path::new(&playing)
                    || self
                        .active_streaming
                        .read()
                        .as_ref()
                        .is_some_and(|(_, s)| s.part == p)
                    || self.downloading.read().values().any(|s| s.part == p)
                {
                    continue;
                }
                if std::fs::remove_file(&p).is_ok() {
                    n += 1;
                }
            }
        }
        n
    }

    /// 缓存上限（字节），0 = 不限制
    pub fn cache_limit(&self) -> u64 {
        self.cache_limit.load(Ordering::Relaxed)
    }

    pub fn set_cache_limit(&self, bytes: u64) {
        self.cache_limit.store(bytes, Ordering::Relaxed);
        self.evict_cache();
    }

    /// LRU 清理：超过上限时从最旧开始删，直到回到上限内。
    /// 跳过正在播放的文件和 .part 下载中间文件（后者不占上限，由下载流程自管）。
    fn evict_cache(&self) {
        let limit = self.cache_limit();
        if limit == 0 {
            return;
        }
        let playing = self
            .current
            .read()
            .as_ref()
            .map(|c| c.path.clone())
            .unwrap_or_default();
        let mut entries = self.cache_entries();
        let mut total = 0u64;
        for (_, len, _) in &entries {
            total += len;
        }
        if total <= limit {
            return;
        }
        entries.sort_unstable_by_key(|entry| entry.2);
        for (p, len, _) in &entries {
            if total <= limit {
                break;
            }
            if !playing.is_empty() && p == Path::new(&playing) {
                continue;
            }
            if std::fs::remove_file(p).is_ok() {
                self.update_index(p, false);
                total = total.saturating_sub(*len);
            }
        }
    }
}
fn probe_duration(path: &Path) -> u64 {
    crate::library::read_from_path(path)
        .ok()
        .map(|t| t.properties().duration().as_millis() as u64)
        .unwrap_or(0)
}
/// 下载 URL 到本地缓存文件，通过 download://progress 事件回报进度
fn download_inner(
    app: &AppHandle,
    engine: &Engine,
    key: &str,
    url: &str,
    dest: &Path,
    info: &TrackInfo,
    stream: Option<&Arc<crate::streaming::StreamingDownload>>,
) -> Result<(), String> {
    let part = stream
        .map(|s| s.part.clone())
        .unwrap_or_else(|| dest.with_extension("part"));
    // 复用共享直连连接池（国内音源一律直连）；Navidrome 自建服可能部署在海外，
    // 按「直连优先 → 传输失败自动切系统代理」处理。
    let resp = if info.kind == "navidrome" {
        crate::net::call_direct_then_proxy(url, Duration::from_secs(30), |agent| {
            agent.get(url).timeout(Duration::from_secs(600)).call()
        })
        .map_err(|e| {
            if crate::net::is_transport_err(&e) {
                crate::net::transport_text().to_string()
            } else {
                crate::net::sanitize_err(&e)
            }
        })
    } else {
        crate::net::with_retry(|| {
            let mut req = crate::net::shared_agent()
                .get(url)
                .timeout(Duration::from_secs(600));
            if info.kind == "bilibili" {
                req = req
                    .set("Referer", "https://www.bilibili.com/")
                    .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
            }
            req.call()
        })
    }
    .map_err(|e| {
        crate::i18n::pick(
            format!("下载音源失败: {e}"),
            format!("Failed to download audio source: {e}"),
        )
    })?;
    let total: u64 = resp
        .header("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if let Some(s) = stream {
        s.set_total(total);
    }

    let title_hint = resp
        .header("content-disposition")
        .and_then(|v| {
            v.split(';')
                .rev()
                .find_map(|seg| seg.trim().strip_prefix("filename="))
                .map(|s| s.trim_matches('"').to_string())
        })
        .unwrap_or_default();

    let mut file = File::create_new(&part).map_err(|e| {
        crate::i18n::pick(
            format!("创建缓存文件失败: {e}"),
            format!("Failed to create cache file: {e}"),
        )
    })?;
    let mut reader = resp.into_reader();
    let mut buf = [0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let io_result = (|| -> Result<(), String> {
        loop {
            let n = reader.read(&mut buf).map_err(|e| {
                crate::i18n::pick(
                    format!("下载数据流中断: {e}"),
                    format!("Audio stream interrupted: {e}"),
                )
            })?;
            if n == 0 {
                break;
            }
            // Preserve the audible stream until the replacement has actually started.
            let stale = {
                let intent = engine.intent.lock();
                intent.waiting.as_deref() != Some(key)
                    && !(intent.pending && intent.waiting.is_none())
            };
            if stale
                && !engine
                    .active_streaming
                    .read()
                    .as_ref()
                    .is_some_and(|(_, active)| active.part == part)
            {
                return Err("superseded".into());
            }
            if received + n as u64 > 1024 * 1024 * 1024 {
                return Err(crate::i18n::pick("音频文件过大", "Audio stream too large").into());
            }
            file.write_all(&buf[..n]).map_err(|e| {
                crate::i18n::pick(
                    format!("写入缓存失败: {e}"),
                    format!("Failed to write cache: {e}"),
                )
            })?;
            received += n as u64;
            // 边下边播：推进数据前沿，唤醒阻塞中的播放端读取器
            if let Some(s) = stream {
                s.publish(received);
            }
            if last_emit.elapsed() >= Duration::from_millis(300) {
                // WebView 挂起（托盘隐藏）时跳过进度推送：避免反复唤醒渲染进程。
                // 恢复后前端 webview://resumed 兜底复位下载条
                let suspended = app
                    .try_state::<crate::AppState>()
                    .map(|st| st.webview_suspended.load(Ordering::SeqCst))
                    .unwrap_or(false);
                // 仅在用户仍在等待本曲开播（尚未流式起播、也未切走）时推送缓冲条，
                // 避免已开播后的后台缓存或已切走的旧下载干扰前端进度条
                let still_waiting = engine.intent.lock().waiting.as_deref() == Some(key);
                if !suspended && still_waiting {
                    last_emit = std::time::Instant::now();
                    let pct = if total > 0 {
                        (received as f64 / total as f64 * 100.0) as u64
                    } else {
                        0
                    };
                    let _ = app.emit(
                        "download://progress",
                        serde_json::json!({ "url": key, "title": info.title, "received": received, "total": total, "pct": pct, "done": false, "stream": true }),
                    );
                }
            }
        }
        // 校验完整性：服务端提前关闭连接（received < Content-Length）不能当成完整缓存落盘
        if received == 0 || (total > 0 && received < total) {
            return Err(crate::i18n::pick(
                format!("下载数据流不完整（{received}/{total} 字节）"),
                format!("Incomplete audio stream ({received}/{total} bytes)"),
            ));
        }
        if !super::has_audio_frame(&part) {
            return Err(crate::i18n::pick("音频数据无效", "Invalid audio data").into());
        }
        Ok(())
    })();
    if let Some(s) = stream {
        // 先终态后重命名：读取器收到 EOF 后释放文件，重命名成功率更高
        s.finish(io_result.is_ok(), received);
    }
    drop(file);
    if let Err(e) = io_result {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    // 播放端可能仍持有 .part 句柄（流式播放中）：Windows 上重命名会失败。
    // 流式模式仅尝试一次，失败直接交由读取器 Drop 收尾（避免白等 3 秒）；
    // 非流式模式短暂重试以应对杀软短暂占用。
    let mut renamed = false;
    let retries = if stream.is_some() { 1 } else { 30 };
    for attempt in 0..retries {
        match std::fs::rename(&part, dest) {
            Ok(()) => {
                renamed = true;
                break;
            }
            Err(_) if attempt + 1 < retries => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
    if !renamed {
        eprintln!("[engine] .part 暂无法重命名（播放中仍持有），由读取器收尾");
    }
    if engine.intent.lock().waiting.as_deref() == Some(key) {
        let _ = app.emit(
            "download://progress",
            serde_json::json!({ "url": key, "received": received, "total": if total == 0 { received } else { total }, "pct": 100, "done": true, "stream": true }),
        );
    }
    if !title_hint.is_empty() {
        let st = app.state::<crate::AppState>();
        let conn = st.db.lock();
        if let Some(row) = db_lookup_source(&conn, url) {
            if row.1.is_empty() {
                crate::db::update_source_title(&conn, row.0, &title_hint);
            }
        }
    }
    Ok(())
}

fn db_lookup_source(conn: &rusqlite::Connection, url: &str) -> Option<(i64, String)> {
    conn.query_row(
        "SELECT id, title FROM sources WHERE url = ?1",
        rusqlite::params![url],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .ok()
}

#[test]
fn audio_index_distinguishes_quality_and_source() {
    let dir = tempfile::tempdir().unwrap();
    let labels = ["标准", "较高", "极高", "高清环绕声", "沉浸环绕声"];
    for label in labels {
        let suffix = quality_suffix(Some(label));
        assert_eq!(decode_label(&suffix).as_deref(), Some(label));
        let name = format!("{}-{suffix}.mp3", audio_id("netease", "1"));
        assert!(crate::cache_dir::audio_name(&name, false));
        std::fs::write(dir.path().join(name), b"data").unwrap();
    }
    assert_eq!(AudioIndex::scan(dir.path()).unwrap().0.len(), labels.len());
    assert_ne!(audio_id("qq", "1"), audio_id("netease", "1"));
}
