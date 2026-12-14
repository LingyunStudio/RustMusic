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

impl Engine {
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
        // 实际音质（FLAC 按无损档），落到缓存键里：换音质后不命中旧缓存
        let q = info
            .quality
            .as_deref()
            .map(|q| {
                if q.eq_ignore_ascii_case("flac") {
                    "flac".to_string()
                } else {
                    q.replace([' ', 'k'], "")
                }
            })
            .unwrap_or_else(|| "d".into());
        let sanitize_seg = |s: &str| -> String {
            let clean: String = s
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .take(96)
                .collect();
            if clean.is_empty() {
                "x".into()
            } else {
                clean
            }
        };
        let q = sanitize_seg(&q);
        // 酷狗的稳定标识在 kgid 字段（其它源都在 qid/nid）——此前匹配元组
        // 只看 qid，kugou 臂永远落空，全部退化成 URL 哈希键：CDN 直链带
        // 轮换签名 → 键每次都变 → 酷狗缓存永远不命中、每次播放都重新下载
        let key = match (
            info.kind.as_str(),
            info.nid,
            info.qid.as_deref(),
            info.kgid.as_deref(),
        ) {
            ("netease", Some(nid), _, _) => format!("net-{nid}-{q}"),
            ("qq", _, Some(qid), _) => format!("qq-{}-{q}", sanitize_seg(qid)),
            ("kugou", _, _, Some(kgid)) => format!("kug-{}-{q}", sanitize_seg(kgid)),
            // B 站：qid 承载 "bvid-cid"，同一分P同一音质只缓存一份
            ("bilibili", _, Some(qid), _) => format!("bili-{}-{q}", sanitize_seg(qid)),
            // Navidrome：qid 为歌曲 id（流地址里的 salt/token 每次都变，
            // 不能按 URL 哈希，否则永远不命中缓存）
            ("navidrome", _, Some(qid), _) => format!("nd-{}-{q}", sanitize_seg(qid)),
            // 自定义在线音源没有稳定 ID，仍按 URL 哈希
            _ => {
                use std::hash::{Hash, Hasher};
                let mut h = std::collections::hash_map::DefaultHasher::new();
                url.hash(&mut h);
                format!("url-{h:016x}-{q}", h = h.finish())
            }
        };
        (key, ext)
    }

    fn cache_path_for(&self, key: &str, ext: &str) -> PathBuf {
        self.downloads_dir.read().join(format!("{key}.{ext}"))
    }

    /// 查找已完整落盘的在线曲目音频缓存（供后台免唤醒预载续播复用）：
    /// 排除 `.part` / `.rm_migrating` 未完成临时文件，若同一曲目存在多档音质缓存则优先取体积最大的文件。
    pub fn find_cached_online_file(&self, kind: &str, raw_id: &str) -> Option<PathBuf> {
        let prefix_tag = match kind {
            "netease" => "net",
            "qq" => "qq",
            "kugou" => "kug",
            "bilibili" => "bili",
            "navidrome" => "nd",
            _ => return None,
        };
        let clean_id: String = raw_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .take(96)
            .collect();
        if clean_id.is_empty() {
            return None;
        }
        let prefix = format!("{prefix_tag}-{clean_id}-");
        let dir = self.downloads_dir.read().clone();
        let rd = std::fs::read_dir(&dir).ok()?;
        let mut best: Option<(u64, PathBuf)> = None;
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            if ext.eq_ignore_ascii_case("part") || ext.eq_ignore_ascii_case("rm_migrating") {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().into_owned();
            if fname.starts_with(&prefix) {
                if let Ok(md) = entry.metadata() {
                    let len = md.len();
                    if len > 0 && best.as_ref().map_or(true, |(b_len, _)| len > *b_len) {
                        best = Some((len, p));
                    }
                }
            }
        }
        best.map(|(_, p)| p)
    }

    /// 运行时热切换音频缓存目录（迁移完成后调用，无需重启）
    pub fn set_downloads_dir(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        *self.downloads_dir.write() = dir;
    }

    /// 播放在线音源：有缓存直接播放，否则后台下载（带进度事件）完成后自动播放。
    /// 下载完成后按缓存上限做 LRU 清理。
    pub fn play_url(self: &Arc<Self>, url: String, info: TrackInfo) -> Result<(), String> {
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
        let (key, ext) = self.cache_key_for(&url, &info);
        let cache = self.cache_path_for(&key, &ext);
        if cache.exists() && cache.metadata().map(|m| m.len() > 0).unwrap_or(false) {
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
            *self.want_url.write() = None;
            return self.play_file(info);
        }
        // 用稳定缓存键 key 登记“用户正在等待播放的目标”：重切回正在下载的同一首歌时
        // 即使服务端签发了新的临时签名直链 url_2 != url_1，仍能准确匹配并触发起播
        *self.want_url.write() = Some(key.clone());
        let is_bili = info.kind == "bilibili";
        let prebuffer_bytes: u64 = if ext == "flac" || ext == "wav" {
            256 * 1024
        } else {
            // B 站 DASH m4s / MP3 / AAC 等有损流：128KB 已有 5~16 秒音频，首包秒开播
            128 * 1024
        };
        let engine = Arc::clone(self);
        let app = self.app.clone();

        // 在同一把写锁内完成"检查是否已有下载 → 复用或登记新下载"，消除读写锁间隙竞态
        let (existing_shared, new_shared) = {
            let mut dl = self.downloading.write();
            if let Some(s) = dl.get(&key).cloned() {
                (Some(s), None)
            } else {
                let s = crate::streaming::StreamingDownload::new(
                    cache.with_extension("part"),
                    cache.clone(),
                );
                dl.insert(key.clone(), Arc::clone(&s));
                (None, Some(s))
            }
        };

        if let Some(shared) = existing_shared {
            let engine = Arc::clone(&engine);
            let want_key = key.clone();
            let cache = cache.clone();
            let url = url.clone();
            let info = info.clone();
            std::thread::spawn(move || loop {
                let (_ready, done, failed) = shared.wait_prebuffer(prebuffer_bytes);
                if failed || done {
                    break;
                }
                if engine.want_url.read().as_deref() != Some(want_key.as_str()) {
                    break;
                }
                if let Ok(mut f) = std::fs::File::open(&shared.part) {
                    let mut head = [0u8; 8];
                    use std::io::Read as _;
                    if f.read(&mut head).unwrap_or(0) == 8 && head[4..8] == *b"ftyp" {
                        shared.set_mp4(true);
                    }
                } else {
                    break;
                }
                {
                    let mut want = engine.want_url.write();
                    if want.as_deref() != Some(want_key.as_str()) {
                        break;
                    }
                    *want = None;
                }
                let mut i = info.clone();
                let target_path = cache.to_string_lossy().into_owned();
                i.path = target_path.clone();
                if let Some((old_p, old_s)) =
                    engine.active_streaming.write().replace((target_path.clone(), Arc::clone(&shared)))
                {
                    if old_p != target_path {
                        old_s.cancel_readers();
                    }
                }
                if let Err(e) = engine.play_file(i) {
                    {
                        let mut act = engine.active_streaming.write();
                        if act.as_ref().is_some_and(|(p, _)| *p == target_path) {
                            *act = None;
                        }
                    }
                    let mut want = engine.want_url.write();
                    if want.is_none() {
                        *want = Some(want_key.clone());
                    }
                    let _ = engine.app.emit(
                        "download://progress",
                        serde_json::json!({
                            "url": url, "done": true, "stream": true,
                            "error": crate::i18n::pick(
                                format!("播放失败：{e}"),
                                format!("Playback failed: {e}"),
                            )
                        }),
                    );
                } else {
                    let _ = engine.app.emit(
                        "download://progress",
                        serde_json::json!({ "url": url, "done": true, "stream": true }),
                    );
                }
                break;
            });
            return Ok(());
        }

        // 边下边播：下载照常落盘 .part，预缓冲达标（或整段完成）即起播，
        // 播放端读取器越过下载前沿时阻塞等待新数据，无需等整段下完。
        let shared = new_shared.expect("new_shared present when existing_shared is None");
        let started = Arc::new(std::sync::atomic::AtomicBool::new(false));

        // 监视线程：预缓冲达标后以流式源起播（仅当用户仍在等这首）。
        // 与下载线程的"完成后播放"通过 started 原子交换保证只有一方起播。
        {
            let engine = Arc::clone(&engine);
            let shared = Arc::clone(&shared);
            let started = Arc::clone(&started);
            let url = url.clone();
            let want_key = key.clone();
            let info = info.clone();
            let cache = cache.clone();
            std::thread::spawn(move || loop {
                let (_ready, done, failed) = shared.wait_prebuffer(prebuffer_bytes);
                if failed || done || started.load(Ordering::Relaxed) {
                    // 整段完成 → 由下载线程负责最终播放；失败 → 其已回报错误
                    break;
                }
                let armed = engine.want_url.read().as_deref() == Some(want_key.as_str());
                if !armed {
                    // 用户暂已切走：继续等下载完成（重新点播可在完成前再入本分支）。
                    // ready >= total 时不再调用 wait_prebuffer(ready+1) 避免立即返回空转
                    let (cur_ready, cur_total, _, _) = shared.snapshot();
                    if cur_total > 0 && cur_ready >= cur_total {
                        std::thread::sleep(Duration::from_millis(50));
                    } else {
                        shared.wait_prebuffer(cur_ready + 1);
                    }
                    continue;
                }
                // 预缓冲达标：嗅探容器（此时文件头必然已落盘）
                if let Ok(mut f) = std::fs::File::open(&shared.part) {
                    let mut head = [0u8; 8];
                    use std::io::Read as _;
                    if f.read(&mut head).unwrap_or(0) == 8 && head[4..8] == *b"ftyp" {
                        shared.set_mp4(true);
                    }
                } else {
                    break;
                }
                // 文件嗅探后再次在写锁下原子核对 want_url，防止用户中途切歌被旧下载劫持
                {
                    let mut want = engine.want_url.write();
                    if want.as_deref() != Some(want_key.as_str()) {
                        continue;
                    }
                    *want = None;
                }
                let mut i = info.clone();
                let target_path = cache.to_string_lossy().into_owned();
                i.path = target_path.clone();
                if let Some((old_p, old_s)) =
                    engine.active_streaming.write().replace((target_path.clone(), Arc::clone(&shared)))
                {
                    if old_p != target_path {
                        old_s.cancel_readers();
                    }
                }
                started.store(true, Ordering::SeqCst);
                if let Err(e) = engine.play_file(i) {
                    // 流式起播失败：回滚标记并恢复等待意图（若用户未切走），
                    // 允许下载完成后的兜底分支按完整缓存接管播放
                    {
                        let mut act = engine.active_streaming.write();
                        if act.as_ref().is_some_and(|(p, _)| *p == target_path) {
                            *act = None;
                        }
                    }
                    started.store(false, Ordering::SeqCst);
                    {
                        let mut want = engine.want_url.write();
                        if want.is_none() {
                            *want = Some(want_key.clone());
                        }
                    }
                    let _ = engine.app.emit(
                        "download://progress",
                        serde_json::json!({
                            "url": url, "done": true, "stream": true,
                            "error": crate::i18n::pick(
                                format!("播放失败：{e}"),
                                format!("Playback failed: {e}"),
                            )
                        }),
                    );
                } else {
                    // 已开始边下边播：立刻收起前端缓冲条，剩余部分后台静默缓存
                    let _ = engine.app.emit(
                        "download://progress",
                        serde_json::json!({ "url": url, "done": true, "stream": true }),
                    );
                }
                break;
            });
        }

        std::thread::spawn(move || {
            let result = download_to(&app, &engine, &key, &url, &cache, is_bili, Some(&shared));
            engine.downloading.write().remove(&key);
            match result {
                Err(e) => {
                    let _ = app.emit(
                        "download://progress",
                        serde_json::json!({ "url": url, "done": true, "stream": true, "error": e }),
                    );
                    // 仅当用户仍在等待或正在流式播放这首时才上报 download-failed，
                    // 避免已切到其他曲目后旧下载失败误触发连跳熔断
                    let part_str = cache.to_string_lossy().into_owned();
                    let was_waiting = engine.want_url.read().as_deref() == Some(key.as_str());
                    let was_streaming = engine
                        .active_streaming
                        .read()
                        .as_ref()
                        .is_some_and(|(p, _)| *p == part_str);
                    if was_waiting || was_streaming {
                        let _ = app.emit(
                            "player://download-failed",
                            serde_json::json!({ "error": e, "wasStreaming": was_streaming }),
                        );
                    }
                    // 用户仍在等这首时原子清除意图，便于下次点击重新发起下载
                    {
                        let mut want = engine.want_url.write();
                        if want.as_deref() == Some(key.as_str()) {
                            *want = None;
                        }
                    }
                }
                Ok(()) => {
                    // 流式源仍在播这首 → 不重复起播；否则（小文件整段下完 /
                    // 总长未知 / 流式起播失败 / 跳歌后重播）在此播放完整缓存
                    let part_str = cache.to_string_lossy().into_owned();
                    let streaming_active = started.load(Ordering::SeqCst)
                        && engine
                            .active_streaming
                            .read()
                            .as_ref()
                            .map_or(false, |(p, _)| *p == part_str);
                    if !streaming_active {
                        // 在写锁下原子检查并消费 want_url，消除与切歌的 TOCTOU 竞态
                        let still_wanted = {
                            let mut want = engine.want_url.write();
                            if want.as_deref() == Some(key.as_str()) {
                                *want = None;
                                true
                            } else {
                                false
                            }
                        };
                        if still_wanted {
                            // 若 .part 因 Windows 句柄延迟释放暂未改名，补试一次 rename，否则直接从 .part 播放
                            let play_path = if cache.exists() {
                                cache.clone()
                            } else {
                                let part = cache.with_extension("part");
                                if part.exists() && std::fs::rename(&part, &cache).is_ok() {
                                    cache.clone()
                                } else if part.exists() {
                                    part
                                } else {
                                    cache.clone()
                                }
                            };
                            let mut info = info;
                            info.path = play_path.to_string_lossy().into_owned();
                            if info.duration_ms == 0 {
                                info.duration_ms = probe_duration(&play_path);
                            }
                            // 播放失败必须回报：此前静默吞噬，前端停在"播放中"
                            // 却没有任何声音，用户无从得知原因
                            if let Err(e) = engine.play_file(info) {
                                let _ = app.emit(
                                    "download://progress",
                                    serde_json::json!({
                                        "url": url, "done": true, "stream": true,
                                        "error": crate::i18n::pick(
                                            format!("播放失败：{e}"),
                                            format!("Playback failed: {e}"),
                                        )
                                    }),
                                );
                            }
                        }
                    }
                    // 下载成功后按上限清理（跳过正在播放/下载中的文件）
                    engine.evict_cache();
                }
            }
        });
        Ok(())
    }

    // ---------- 缓存管理 ----------

    /// 缓存目录内所有完整缓存文件（含大小与最后访问时间），按新旧降序
    fn cache_entries(&self) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
        let mut out = Vec::new();
        let dir = self.downloads_dir.read().clone();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let p = e.path();
                if !p.is_file() {
                    continue;
                }
                if p.extension().and_then(|x| x.to_str()) == Some("part") {
                    continue;
                }
                let Ok(meta) = e.metadata() else { continue };
                let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                out.push((p, meta.len(), mtime));
            }
        }
        out.sort_by(|a, b| b.2.cmp(&a.2)); // 新 -> 旧
        out
    }

    /// 当前缓存占用（字节）与文件数（直接遍历累加，不分配/排序条目列表）
    pub fn cache_usage(&self) -> (u64, u32) {
        let dir = self.downloads_dir.read().clone();
        let Ok(rd) = std::fs::read_dir(&dir) else {
            return (0, 0);
        };
        let mut total = 0u64;
        let mut count = 0u32;
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("part") {
                continue;
            }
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
        let active_dl: std::collections::HashSet<String> =
            self.downloading.read().keys().cloned().collect();
        let mut n = 0u32;
        for (p, _, _) in self.cache_entries() {
            if !playing.is_empty() && p == PathBuf::from(&playing) {
                continue;
            }
            if std::fs::remove_file(&p).is_ok() {
                n += 1;
            }
        }
        // 同步清掉失败残留的孤立 .part 文件（排除正在下载中的键）
        let dir = self.downloads_dir.read().clone();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("part") {
                    continue;
                }
                let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                if active_dl.contains(stem) {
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
        let entries = self.cache_entries();
        let mut total = 0u64;
        for (_, len, _) in &entries {
            total += len;
        }
        if total <= limit {
            return;
        }
        for (p, len, _) in entries.iter().rev() {
            if total <= limit {
                break;
            }
            if !playing.is_empty() && *p == PathBuf::from(&playing) {
                continue;
            }
            if std::fs::remove_file(p).is_ok() {
                total = total.saturating_sub(*len);
            }
        }
    }
}
fn probe_duration(path: &Path) -> u64 {
    lofty::read_from_path(path)
        .ok()
        .map(|t| t.properties().duration().as_millis() as u64)
        .unwrap_or(0)
}
/// 下载 URL 到本地缓存文件，通过 download://progress 事件回报进度
fn download_to(
    app: &AppHandle,
    engine: &Engine,
    key: &str,
    url: &str,
    dest: &Path,
    with_bili_headers: bool,
    stream: Option<&Arc<crate::streaming::StreamingDownload>>,
) -> Result<(), String> {
    let r = download_inner(app, engine, key, url, dest, with_bili_headers, stream);
    if let Some(s) = stream {
        // 保证失败时读取端也能立即终止（成功路径已在 inner 内 finish）
        if r.is_err() {
            s.finish(false, 0);
        }
    }
    r
}

fn download_inner(
    app: &AppHandle,
    engine: &Engine,
    key: &str,
    url: &str,
    dest: &Path,
    with_bili_headers: bool,
    stream: Option<&Arc<crate::streaming::StreamingDownload>>,
) -> Result<(), String> {
    let part = dest.with_extension("part");
    // 复用共享直连连接池（国内音源一律直连）；Navidrome 自建服可能部署在海外，
    // 按「直连优先 → 传输失败自动切系统代理」处理。
    let resp = if key.starts_with("nd-") {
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
            if with_bili_headers {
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

    let mut file = File::create(&part).map_err(|e| {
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
                let still_waiting = engine.want_url.read().as_deref() == Some(key);
                if !suspended && still_waiting {
                    last_emit = std::time::Instant::now();
                    let pct = if total > 0 {
                        (received as f64 / total as f64 * 100.0) as u64
                    } else {
                        0
                    };
                    let _ = app.emit(
                        "download://progress",
                        serde_json::json!({ "url": url, "received": received, "total": total, "pct": pct, "done": false, "stream": true }),
                    );
                }
            }
        }
        // 校验完整性：服务端提前关闭连接（received < Content-Length）不能当成完整缓存落盘
        if total > 0 && received < total {
            return Err(crate::i18n::pick(
                format!("下载数据流不完整（{received}/{total} 字节）"),
                format!("Incomplete audio stream ({received}/{total} bytes)"),
            ));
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
    if engine.want_url.read().as_deref() == Some(key) {
        let _ = app.emit(
            "download://progress",
            serde_json::json!({ "url": url, "received": received, "total": if total == 0 { received } else { total }, "pct": 100, "done": true, "stream": true }),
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
