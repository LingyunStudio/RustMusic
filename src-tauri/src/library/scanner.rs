//! 曲库全量并发扫描与监控目录实时变更监听。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use rayon::prelude::*;
use tauri::{AppHandle, Emitter, Manager};
use walkdir::WalkDir;

use crate::db::{self, NewTrack};
use crate::AppState;

use super::covers::gc_orphan_covers;
use super::metadata::parse_track;
use super::{is_audio, norm_path};

/// 扫描进行中标志 + 补扫请求：add_folder/remove_folder/rescan/drop_paths 都会
/// 触发扫描，快速连点会并发跑多份 run_scan（进度事件交错、delete_missing
/// 后写者胜、解析与 IO 全部翻倍）。已在跑时只登记一次补扫，结束后重跑一轮。
static SCAN_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static SCAN_RERUN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn spawn_scan(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    if SCAN_RUNNING.swap(true, Ordering::SeqCst) {
        SCAN_RERUN.store(true, Ordering::SeqCst);
        return;
    }
    let a = app.clone();
    std::thread::spawn(move || {
        loop {
            run_scan(a.clone());
            if !SCAN_RERUN.swap(false, Ordering::SeqCst) {
                // 收尾竞态：swap 读到 false 之后、RUNNING 置 false 之前，
                // 新调用方可能登记 RERUN 后离开——置 false 后复查一次，
                // 有人登记就接管继续跑（lost wakeup 防护）
                SCAN_RUNNING.store(false, Ordering::SeqCst);
                if SCAN_RERUN.load(Ordering::SeqCst) && !SCAN_RUNNING.swap(true, Ordering::SeqCst) {
                    continue;
                }
                break;
            }
        }
    });
}

fn scan_entry(e: &walkdir::DirEntry) -> bool {
    let name = e.file_name().to_string_lossy();
    if e.file_type().is_dir() {
        return name != "RustMusicCache-v2" || !e.path().join(".rustmusic-cache-v2").is_file();
    }
    !name.starts_with(".rustmusic-edit-")
}

pub fn run_scan(app: AppHandle) {
    let st = app.state::<AppState>();
    let folders = {
        let conn = st.db.lock();
        db::list_folders(&conn)
    };
    let mut prefixes = Vec::new();
    let same_folders = |conn: &rusqlite::Connection| {
        let now = db::list_folders(conn);
        now.len() == folders.len()
            && folders
                .iter()
                .all(|f| now.iter().any(|g| g.id == f.id && g.path == f.path))
    };

    let emit = |done: usize, total: usize, active: bool| {
        let payload = serde_json::json!({ "done": done, "total": total, "active": active });
        // 快照留给挂起恢复后的补发（webview://resumed → get_scan_state）
        let suspended = if let Some(st) = app.try_state::<AppState>() {
            *st.scan_last.lock() = payload.clone();
            st.webview_suspended
                .load(std::sync::atomic::Ordering::Relaxed)
        } else {
            false
        };
        if !suspended {
            let _ = app.emit_to("main", "scan://progress", payload);
        }
    };

    if folders.is_empty() {
        // 没有监控文件夹时不再清空全库：拖拽入库的单曲不在任何监控目录里，
        // 此时的“扫描”对它们没有管辖权（delete_missing 同样按前缀过滤）
        emit(0, 0, true);
        emit(0, 0, false);
        return;
    }

    // 收集音频文件（mtime/size 直接取目录枚举自带的 metadata，
    // 免去每个文件再单独 open 一次；大目录扫描时间约省三分之一）
    struct Found {
        path: PathBuf,
        mtime: i64,
        size: i64,
    }
    let mut files: Vec<Found> = Vec::new();
    for f in &folders {
        let mut complete = true;
        for result in WalkDir::new(&f.path)
            .follow_links(false)
            .into_iter()
            .filter_entry(scan_entry)
        {
            let entry = match result {
                Ok(entry) => entry,
                Err(_) => {
                    complete = false;
                    continue;
                }
            };
            if entry.file_type().is_file() && is_audio(entry.path()) {
                let (mtime, size) = match entry.metadata() {
                    Ok(m) => (
                        m.modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0),
                        m.len() as i64,
                    ),
                    Err(_) => {
                        complete = false;
                        continue;
                    }
                };
                files.push(Found {
                    path: entry.into_path(),
                    mtime,
                    size,
                });
            }
        }
        // Offline volumes and permission errors are not evidence of deletion.
        if complete {
            prefixes.push(f.path.clone());
        }
    }
    let total = files.len();
    emit(0, total, true);

    // 现有库记录
    let existing: HashMap<String, (i64, i64, f64)> = {
        let conn = st.db.lock();
        db::track_paths(&conn)
            .into_iter()
            .map(|(p, mt, sz, dur)| (p, (mt, sz, dur)))
            .collect()
    };

    let mut seen: HashSet<String> = HashSet::with_capacity(files.len());
    let mut to_parse: Vec<PathBuf> = Vec::new();
    for f in &files {
        let np = norm_path(&f.path);
        seen.insert(np.clone());
        match existing.get(&np) {
            // duration<=0 说明上次元数据解析失败（标签里一个坏字段会让 lofty 整体报错），
            // 文件未变也重新解析，让历史坏记录在下次扫描时自愈
            Some((emt, esz, edur)) if *emt == f.mtime && *esz == f.size && *edur > 0.0 => {}
            _ => to_parse.push(f.path.clone()),
        }
    }

    // 并行解析 + 分批入库。
    // 用小线程池而非全局池：parse_track 会把内嵌封面整图解码（一张大图可占
    // 数十 MB），并发度 = 核数时扫描期内存峰值可达数百 MB；4 线程把峰值压到
    // 可控范围，扫描本身以 IO/解码为主，收益远大于速度损失
    static PARSE_POOL: std::sync::OnceLock<rayon::ThreadPool> = std::sync::OnceLock::new();
    let pool = PARSE_POOL.get_or_init(|| {
        let n = std::thread::available_parallelism()
            .map(|n| n.get().min(4))
            .unwrap_or(4);
        rayon::ThreadPoolBuilder::new()
            .num_threads(n)
            .build()
            .expect("build parse pool")
    });
    let mut done = total - to_parse.len();
    emit(done, total, true);
    for chunk in to_parse.chunks(24) {
        let app_data = st.app_data.clone();
        let parsed: Vec<Option<NewTrack>> = pool.install(|| {
            chunk
                .par_iter()
                .map(|p| parse_track(p, &app_data))
                .collect()
        });
        {
            let conn = st.db.lock();
            // 攒批单事务：一批 24 条共享一次提交（fsync），替代逐条隐式事务。
            if !same_folders(&conn) {
                emit(done, total, false);
                return;
            }
            let result = (|| -> Result<(), String> {
                let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
                for t in parsed.into_iter().flatten() {
                    db::upsert_track(&tx, &t)?;
                }
                tx.commit().map_err(|e| e.to_string())
            })();
            if let Err(e) = result {
                eprintln!("[library] scan aborted: {e}");
                emit(done, total, false);
                return;
            }
        }
        done += chunk.len();
        emit(done, total, true);
    }

    // 清理已删除文件，并回收不再被任何本地曲目引用的孤儿封面缓存
    let referenced_covers = {
        let conn = st.db.lock();
        if !same_folders(&conn) {
            emit(done, total, false);
            return;
        }
        // A failed nested root also invalidates a containing root.
        if prefixes.len() == folders.len() {
            if let Err(e) = db::delete_missing(&conn, &seen, &prefixes) {
                eprintln!("[library] reconciliation failed: {e}");
            }
        }
        db::referenced_covers(&conn)
    };
    gc_orphan_covers(&st.app_data, &referenced_covers);
    emit(total, total, false);
    notify_library_changed(&app);
}

fn notify_library_changed(app: &AppHandle) {
    use std::sync::atomic::Ordering;

    let st = app.state::<AppState>();
    st.library_rev.fetch_add(1, Ordering::Relaxed);
    // 若主窗口可见且非挂起，通知前端静默刷新（覆盖后台目录自动监听触发的增量扫描）
    if !st.webview_suspended.load(Ordering::Relaxed) {
        let _ = app.emit_to("main", "library://changed", serde_json::json!({}));
    }
}

pub fn migrate_local_tags(app: AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        match super::tags::repair_cache(&state.db) {
            Ok(0) => {}
            Ok(_) => notify_library_changed(&app),
            Err(e) => eprintln!("[library] 旧曲库标签修复失败: {e}"),
        }
        let has_folders = !db::list_folders(&state.db.lock()).is_empty();
        if has_folders {
            spawn_scan(&app);
        }
    });
}

/// 跨平台实时目录自动监听（兼容本地磁盘与 SMB/NAS 网络映射盘）：
/// 定期基于目录元数据指纹检测监控文件夹内音频与 `.lrc` 歌词的新增、删除、重命名与修改，
/// 发现变更后等待 2 秒写入稳定期即自动触发增量扫描入库，无需手动进设置页点“重新扫描”。
pub fn spawn_folder_watcher(app: AppHandle) {
    std::thread::Builder::new()
        .name("library-folder-watcher".into())
        .spawn(move || {
            let compute_fingerprint = |folders: &[crate::models::Folder]| -> (usize, u64) {
                let mut count = 0usize;
                let mut acc = 0xcbf2_9ce4_8422_2325u64;
                for f in folders {
                    // 将文件夹自身纳入指纹，增删文件夹也能区分基线
                    let mut fh = std::collections::hash_map::DefaultHasher::new();
                    f.path.hash(&mut fh);
                    acc ^= fh.finish();
                    for entry in WalkDir::new(&f.path)
                        .follow_links(false)
                        .into_iter()
                        .filter_entry(scan_entry)
                        .filter_map(|e| e.ok())
                    {
                        if !entry.file_type().is_file() {
                            continue;
                        }
                        let p = entry.path();
                        let is_lrc = p
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.eq_ignore_ascii_case("lrc"))
                            .unwrap_or(false);
                        if !is_audio(p) && !is_lrc {
                            continue;
                        }
                        count += 1;
                        let (mtime, size) = entry
                            .metadata()
                            .ok()
                            .map(|m| {
                                let mt = m
                                    .modified()
                                    .ok()
                                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                    .map(|d| d.as_secs())
                                    .unwrap_or(0);
                                (mt, m.len())
                            })
                            .unwrap_or((0, 0));
                        let mut eh = std::collections::hash_map::DefaultHasher::new();
                        p.hash(&mut eh);
                        mtime.hash(&mut eh);
                        size.hash(&mut eh);
                        // 交换律无关异或累加：与目录枚举顺序无关，稳定零抖动
                        acc = acc.wrapping_add(eh.finish() ^ (mtime.rotate_left(17)) ^ size);
                    }
                }
                (count, acc)
            };

            let mut last_fp: Option<(usize, u64)> = None;
            let mut scan_cost = 0;
            loop {
                let suspended = app
                    .try_state::<AppState>()
                    .map(|st| st.webview_suspended.load(std::sync::atomic::Ordering::Relaxed))
                    .unwrap_or(false);
                // Back off slow recursive walks (large libraries and sleeping NAS).
                let interval_secs = if suspended { 45u64 } else { 10u64 }.max(scan_cost);
                std::thread::sleep(std::time::Duration::from_secs(interval_secs));

                if SCAN_RUNNING.load(std::sync::atomic::Ordering::Relaxed) {
                    // Retain the pre-scan fingerprint so concurrent changes are not swallowed.
                    continue;
                }
                let folders = match app.try_state::<AppState>() {
                    Some(st) => {
                        let conn = st.db.lock();
                        db::list_folders(&conn)
                    }
                    None => continue,
                };
                if folders.is_empty() {
                    last_fp = Some((0, 0));
                    continue;
                }
                let started = std::time::Instant::now();
                let fp = compute_fingerprint(&folders);
                scan_cost = (started.elapsed().as_secs() * 5).min(120);
                match last_fp {
                    None => {
                        last_fp = Some(fp);
                    }
                    Some(prev) if prev != fp => {
                        // 等待 2 秒让外部批量拷贝文件落稳后再复测并启动增量扫描
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        if !SCAN_RUNNING.load(std::sync::atomic::Ordering::Relaxed) {
                            last_fp = Some(fp);
                            spawn_scan(&app);
                        }
                    }
                    _ => {}
                }
            }
        })
        .ok();
}

pub(super) fn file_stat(p: &Path) -> (i64, i64) {
    match fs::metadata(p) {
        Ok(m) => (
            m.modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0),
            m.len() as i64,
        ),
        Err(_) => (0, 0),
    }
}
