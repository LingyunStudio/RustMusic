//! 本地监控目录与本地曲目表读写。

fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::models::{Folder, TrackMeta};

use super::now_secs;

// ---------- folders ----------

pub fn list_folders(conn: &Connection) -> Vec<Folder> {
    let mut stmt = match conn.prepare("SELECT id, path FROM folders ORDER BY id") {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    stmt.query_map([], |r| {
        Ok(Folder {
            id: r.get(0)?,
            path: r.get(1)?,
        })
    })
    .map(|rows| rows.filter_map(|r| r.ok()).collect())
    .unwrap_or_default()
}

/// 加入监控文件夹。返回 (id, 是否新添加)：已存在时不重复插入、
/// 返回既有 id（INSERT OR IGNORE + last_insert_rowid 在冲突时拿到的是
/// 本连接上一次插入的无关 rowid）
pub fn add_folder(conn: &Connection, path: &str) -> Result<(i64, bool), String> {
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM folders WHERE path = ?1",
            params![path],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(id) = existing {
        return Ok((id, false));
    }
    match conn.execute("INSERT INTO folders(path) VALUES(?1)", params![path]) {
        Ok(_) => Ok((conn.last_insert_rowid(), true)),
        // 并发添加同一路径：INSERT 撞 UNIQUE——回查拿到既有 id（保持幂等）
        Err(_) => {
            let id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM folders WHERE path = ?1",
                    params![path],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            match id {
                Some(id) => Ok((id, false)),
                None => Err(crate::i18n::pick("写入监控文件夹失败", "Failed to save watched folder").into()),
            }
        }
    }
}

pub fn remove_folder(conn: &Connection, id: i64) {
    let path: Option<String> = conn
        .query_row("SELECT path FROM folders WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .optional()
        .ok()
        .flatten();
    if let Some(p) = path {
        // 软删除该文件夹下的全部曲目（missing=1）：
        // 记录保留（喜欢/最近播放仍显示），文件夹重新添加后扫描复活。
        // 仅在 Windows 上按小写比较路径。
        // 跨平台目录前缀匹配：使用当前平台分隔符且不重复追加（兼容 Linux/macOS 的 `/`
        // 以及 Windows 盘符根 `D:\`）
        let sep = std::path::MAIN_SEPARATOR;
        let folder_prefix = |raw: &str| -> (String, String) {
            let key = path_key(raw);
            let pref = if key.ends_with('/') || key.ends_with('\\') {
                key.clone()
            } else {
                format!("{key}{sep}")
            };
            (key, pref)
        };
        let (pl, pref) = folder_prefix(&p);
        // 排除仍被其他剩余监控目录覆盖的曲目（例如同时监控 D:\Music 与 D:\Music\Downloads 时移除其中之一）
        let remaining: Vec<(String, String)> = conn
            .prepare("SELECT path FROM folders WHERE id != ?1")
            .map(|mut s| {
                s.query_map(params![id], |r| r.get::<_, String>(0))
                    .map(|rows| rows.filter_map(|x| x.ok()).map(|fp| folder_prefix(&fp)).collect())
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        let paths: Vec<String> = conn
            .prepare("SELECT path FROM tracks WHERE missing = 0")
            .map(|mut s| {
                s.query_map([], |r| r.get::<_, String>(0))
                    .map(|rows| rows.filter_map(|x| x.ok()).collect())
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        let hit: Vec<String> = paths
            .into_iter()
            .filter(|x| {
                let l = path_key(x);
                let in_removed = l == pl || l.starts_with(&pref);
                let in_remaining = remaining
                    .iter()
                    .any(|(rk, rp)| l == *rk || l.starts_with(rp));
                in_removed && !in_remaining
            })
            .collect();
        if !hit.is_empty() {
            if let Ok(tx) = conn.unchecked_transaction() {
                for x in &hit {
                    let _ = tx.execute("UPDATE tracks SET missing = 1 WHERE path = ?1", params![x]);
                }
                let _ = tx.commit();
            }
        }
    }
    let _ = conn.execute("DELETE FROM folders WHERE id = ?1", params![id]);
}

// ---------- tracks ----------

pub struct NewTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_no: i64,
    pub disc: i64,
    pub year: i64,
    pub duration: f64,
    pub format: String,
    pub bitrate: i64,
    pub sample_rate: i64,
    pub bit_depth: i64,
    pub cover: String,
    pub lrc_path: String,
    pub size: i64,
    pub mtime: i64,
}

pub fn upsert_track(conn: &Connection, t: &NewTrack) {
    let _ = conn.execute(
        r#"INSERT INTO tracks(path, title, artist, album, album_artist, track_no, disc, year,
             duration, format, bitrate, sample_rate, bit_depth, cover, lrc_path, size, mtime, added_at)
           VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)
           ON CONFLICT(path) DO UPDATE SET
             title=?2, artist=?3, album=?4, album_artist=?5, track_no=?6, disc=?7, year=?8,
             duration=?9, format=?10, bitrate=?11, sample_rate=?12, bit_depth=?13,
             cover=?14, lrc_path=?15, size=?16, mtime=?17, missing=0"#,
        params![
            t.path, t.title, t.artist, t.album, t.album_artist, t.track_no, t.disc, t.year,
            t.duration, t.format, t.bitrate, t.sample_rate, t.bit_depth, t.cover, t.lrc_path,
            t.size, t.mtime, now_secs(),
        ],
    );
}

#[allow(clippy::too_many_arguments)]
pub fn update_track_tags(
    conn: &Connection,
    id: i64,
    title: &str,
    artist: &str,
    album: &str,
    album_artist: &str,
    track_no: i64,
    year: i64,
    size: i64,
    mtime: i64,
) -> Option<TrackMeta> {
    let _ = conn.execute(
        "UPDATE tracks SET title=?2, artist=?3, album=?4, album_artist=?5, track_no=?6, year=?7, size=?8, mtime=?9 WHERE id=?1",
        params![id, title, artist, album, album_artist, track_no, year, size, mtime],
    );
    get_track(conn, id)
}

pub fn track_paths(conn: &Connection) -> Vec<(String, i64, i64, f64)> {
    let mut stmt = match conn.prepare("SELECT path, mtime, size, duration FROM tracks") {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
}

/// 扫描后的失效标记与复活。
/// 语义：**只有监控目录范围内的记录参与 missing 判定**——拖拽入库的单曲、
/// 下载保存目录等不在任何监控文件夹里的文件不归扫描管辖，绝不能因一次
/// 扫描被误标丢失（“拖入的单曲在下次扫描后从资料库消失”的根因）。
/// 只更新状态真正变化的行：SQLite 对值未变的 UPDATE 也会重写行弄脏页，
/// 大库一次扫描曾把整张表无差别重写一遍。
pub fn delete_missing(conn: &Connection, seen: &HashSet<String>, folder_prefixes: &[String]) {
    let sep = std::path::MAIN_SEPARATOR;
    // 前缀小写比较（Windows 路径大小写不敏感）；目录以平台分隔符结尾匹配子路径
    let prefixes: Vec<String> = folder_prefixes
        .iter()
        .map(|p| {
            let l = path_key(p);
            if l.ends_with('/') || l.ends_with('\\') {
                l
            } else {
                format!("{l}{sep}")
            }
        })
        .collect();
    // Windows 下对 seen 同步构建小写集合，避免目录大小写变化导致同一文件被误标失联
    #[cfg(windows)]
    let seen_lower: HashSet<String> = seen.iter().map(|s| s.to_lowercase()).collect();
    let all: Vec<(String, i64)> = match conn.prepare("SELECT path, missing FROM tracks") {
        Ok(mut s) => s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|rows| rows.filter_map(|x| x.ok()).collect())
            .unwrap_or_default(),
        Err(e) => {
            eprintln!("[db] 读取曲目状态失败: {e}");
            return;
        }
    };
    let mut to_stale: Vec<String> = Vec::new();
    let mut to_revive: Vec<String> = Vec::new();
    for (p, missing) in all {
        let lower = path_key(&p);
        let in_scope = prefixes.iter().any(|pre| lower.starts_with(pre.as_str()));
        if !in_scope {
            continue; // 监控范围之外：扫描无权判定
        }
        #[cfg(windows)]
        let is_seen = seen_lower.contains(&lower);
        #[cfg(not(windows))]
        let is_seen = seen.contains(&p);
        if !is_seen && missing == 0 {
            to_stale.push(p);
        } else if is_seen && missing != 0 {
            to_revive.push(p);
        }
    }
    if to_stale.is_empty() && to_revive.is_empty() {
        return;
    }
    let Ok(tx) = conn.unchecked_transaction() else {
        for p in &to_stale {
            let _ = conn.execute("UPDATE tracks SET missing = 1 WHERE path = ?1", params![p]);
        }
        for p in &to_revive {
            let _ = conn.execute("UPDATE tracks SET missing = 0 WHERE path = ?1", params![p]);
        }
        return;
    };
    for p in &to_stale {
        let _ = tx.execute("UPDATE tracks SET missing = 1 WHERE path = ?1", params![p]);
    }
    for p in &to_revive {
        let _ = tx.execute("UPDATE tracks SET missing = 0 WHERE path = ?1", params![p]);
    }
    let _ = tx.commit();
}

fn row_to_meta(r: &Row) -> rusqlite::Result<TrackMeta> {
    Ok(TrackMeta {
        id: r.get(0)?,
        path: r.get(1)?,
        title: r.get(2)?,
        artist: r.get(3)?,
        album: r.get(4)?,
        album_artist: r.get(5)?,
        track_no: r.get(6)?,
        disc: r.get(7)?,
        year: r.get(8)?,
        duration: r.get(9)?,
        format: r.get(10)?,
        bitrate: r.get(11)?,
        sample_rate: r.get(12)?,
        bit_depth: r.get(13)?,
        cover: r.get(14)?,
        has_lrc: !r.get::<_, String>(15)?.is_empty(),
        size: r.get(16)?,
        mtime: r.get(17)?,
        liked: r.get::<_, i64>(18)? != 0,
        play_count: r.get(19)?,
        last_played: r.get(20)?,
        missing: r.get::<_, i64>(21)? != 0,
        liked_at: r.get(22)?,
    })
}

const TRACK_SELECT: &str = r#"
SELECT t.id, t.path, t.title, t.artist, t.album, t.album_artist, t.track_no, t.disc, t.year,
       t.duration, t.format, t.bitrate, t.sample_rate, t.bit_depth, t.cover, t.lrc_path,
       t.size, t.mtime,
       CASE WHEN l.track_id IS NULL THEN 0 ELSE 1 END,
       COALESCE(s.play_count, 0), COALESCE(s.last_played, 0), t.missing,
       COALESCE(l.liked_at, 0)
FROM tracks t
LEFT JOIN liked l ON l.track_id = t.id
LEFT JOIN stats s ON s.track_id = t.id
"#;

pub fn list_tracks(conn: &Connection) -> Vec<TrackMeta> {
    let mut stmt = match conn.prepare(&(TRACK_SELECT.to_string() + "ORDER BY t.id")) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[db] 读取曲目列表失败: {e}");
            return vec![];
        }
    };
    stmt.query_map([], row_to_meta)
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
}

pub fn get_track(conn: &Connection, id: i64) -> Option<TrackMeta> {
    conn.query_row(
        &(TRACK_SELECT.to_string() + "WHERE t.id = ?1"),
        params![id],
        row_to_meta,
    )
    .optional()
    .ok()
    .flatten()
}

pub fn get_track_by_path(conn: &Connection, path: &str) -> Option<TrackMeta> {
    conn.query_row(
        &(TRACK_SELECT.to_string() + "WHERE t.path = ?1"),
        params![path],
        row_to_meta,
    )
    .optional()
    .ok()
    .flatten()
}

pub fn get_track_path(conn: &Connection, id: i64) -> Option<String> {
    conn.query_row("SELECT path FROM tracks WHERE id = ?1", params![id], |r| {
        r.get(0)
    })
    .optional()
    .ok()
    .flatten()
}

#[allow(dead_code)]
pub fn get_lrc_path(conn: &Connection, id: i64) -> Option<String> {
    let v: Option<String> = conn
        .query_row(
            "SELECT lrc_path FROM tracks WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    v.filter(|s| !s.is_empty())
}

pub fn is_cover_referenced(conn: &Connection, cover_path: &str) -> bool {
    if cover_path.is_empty() {
        return false;
    }
    conn.query_row(
        "SELECT 1 FROM tracks WHERE cover = ?1 LIMIT 1",
        params![cover_path],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn referenced_covers(conn: &Connection) -> HashSet<String> {
    let mut stmt = match conn.prepare("SELECT DISTINCT cover FROM tracks WHERE cover != ''") {
        Ok(s) => s,
        Err(_) => return HashSet::new(),
    };
    stmt.query_map([], |r| r.get::<_, String>(0))
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
}

pub fn delete_track(conn: &Connection, id: i64) {
    let row_key = format!("track:{id}");
    let tid_str = id.to_string();
    let _ = conn.execute("DELETE FROM tracks WHERE id = ?1", params![id]);
    let _ = conn.execute("DELETE FROM liked WHERE track_id = ?1", params![id]);
    let _ = conn.execute("DELETE FROM stats WHERE track_id = ?1", params![id]);
    let _ = conn.execute(
        "DELETE FROM playlist_tracks WHERE track_id = ?1 AND kind = 'local'",
        params![id],
    );
    let _ = conn.execute(
        "DELETE FROM manual_order WHERE list IN ('library', 'liked') AND row_key = ?1",
        params![row_key],
    );
    let _ = conn.execute(
        "DELETE FROM lyrics_cache WHERE kind IN ('local_manual', 'local_auto') AND rid = ?1",
        params![tid_str],
    );
}

pub fn delete_tracks(conn: &Connection, ids: &[i64]) {
    if ids.is_empty() {
        return;
    }
    match conn.unchecked_transaction() {
        Ok(tx) => {
            for &id in ids {
                let row_key = format!("track:{id}");
                let tid_str = id.to_string();
                let _ = tx.execute("DELETE FROM tracks WHERE id = ?1", params![id]);
                let _ = tx.execute("DELETE FROM liked WHERE track_id = ?1", params![id]);
                let _ = tx.execute("DELETE FROM stats WHERE track_id = ?1", params![id]);
                let _ = tx.execute(
                    "DELETE FROM playlist_tracks WHERE track_id = ?1 AND kind = 'local'",
                    params![id],
                );
                let _ = tx.execute(
                    "DELETE FROM manual_order WHERE list IN ('library', 'liked') AND row_key = ?1",
                    params![row_key],
                );
                let _ = tx.execute(
                    "DELETE FROM lyrics_cache WHERE kind IN ('local_manual', 'local_auto') AND rid = ?1",
                    params![tid_str],
                );
            }
            if let Err(e) = tx.commit() {
                eprintln!("[db] delete_tracks commit 失败: {e}");
            }
        }
        Err(e) => {
            eprintln!("[db] delete_tracks 开启事务失败，回退逐条删除: {e}");
            for &id in ids {
                delete_track(conn, id);
            }
        }
    }
}

pub fn like_track(conn: &Connection, id: i64, on: bool) {
    if on {
        // 重复喜欢不刷新时间戳（ON CONFLICT DO NOTHING），保持首次喜欢时间
        let _ = conn.execute(
            "INSERT INTO liked(track_id, liked_at) VALUES(?1, ?2)
             ON CONFLICT(track_id) DO NOTHING",
            params![id, now_secs()],
        );
    } else {
        let _ = conn.execute("DELETE FROM liked WHERE track_id = ?1", params![id]);
    }
}

pub fn record_play(conn: &Connection, id: i64) {
    let _ = conn.execute(
        "INSERT INTO stats(track_id, play_count, last_played) VALUES(?1, 1, ?2)
         ON CONFLICT(track_id) DO UPDATE SET play_count = play_count + 1, last_played = ?2",
        params![id, now_secs()],
    );
}
