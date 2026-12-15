//! 播放列表、本地/在线混合条目与手动排序表读写。

use rusqlite::{params, Connection, OptionalExtension};

use crate::models::Playlist;

use super::now_secs;

// ---------- playlists ----------

pub fn list_playlists(conn: &Connection) -> Vec<Playlist> {
    // 歌单摘要查询：仅返回侧边栏与选择弹窗所需的头信息、曲目总数、本地 track_ids 与首曲封面，
    // 不再每次跨 IPC 全量序列化所有歌单的 N×M 条完整曲目明细（明细进入歌单页或下载时由 get_playlist_entries 按需单查）
    let mut stmt = match conn.prepare(
        "SELECT p.id, p.name, p.created_at, p.remote_kind, p.remote_pid, p.origin_name,
                COALESCE(pt.kind, ''), COALESCE(pt.track_id, 0),
                COALESCE(t.cover, ot.cover, '') AS cover
         FROM playlists p
         LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
         LEFT JOIN tracks t ON pt.kind = 'local' AND t.id = pt.track_id
         LEFT JOIN online_tracks ot ON pt.kind != 'local' AND ot.kind = pt.kind AND ot.rid = pt.online_id
         ORDER BY p.sort_pos, p.id, pt.position, pt.rowid",
    ) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[db] 读取播放列表失败: {e}");
            return vec![];
        }
    };
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, String>(8)?,
            ))
        })
        .map(|rows| rows.filter_map(|x| x.ok()).collect::<Vec<_>>())
        .unwrap_or_default();
    let mut order: Vec<i64> = Vec::new();
    let mut map: std::collections::HashMap<i64, Playlist> = std::collections::HashMap::new();
    for (id, name, created_at, remote_kind, remote_pid, origin_name, kind, track_id, cover) in rows
    {
        let pl = map.entry(id).or_insert_with(|| {
            order.push(id);
            Playlist {
                id,
                name,
                track_ids: vec![],
                entries: vec![],
                entry_count: 0,
                entries_loaded: true,
                cover: String::new(),
                created_at,
                remote_kind,
                remote_pid,
                origin_name,
            }
        });
        if kind.is_empty() {
            continue;
        }
        pl.entry_count += 1;
        pl.entries_loaded = false;
        if pl.cover.is_empty() && !cover.is_empty() {
            pl.cover = cover;
        }
        if kind == "local" {
            pl.track_ids.push(track_id);
        }
    }
    order.into_iter().filter_map(|id| map.remove(&id)).collect()
}

pub fn get_playlist_entries_meta(conn: &Connection, pid: i64) -> Vec<crate::models::PlaylistEntryMeta> {
    playlist_entries(conn, pid)
        .into_iter()
        .map(|r| crate::models::PlaylistEntryMeta {
            rowid: r.rowid,
            kind: r.kind.clone(),
            track_id: (r.kind == "local").then_some(r.track_id),
            online_id: (r.kind != "local").then_some(r.online_id),
            title: r.title,
            artist: r.artist,
            album: r.album,
            cover: r.cover,
            duration: r.duration,
            media_mid: r.media_mid,
            vip: r.vip,
            last_played: r.last_played,
            liked_at: r.liked_at,
        })
        .collect()
}

pub fn create_playlist(conn: &Connection, name: &str) -> Result<i64, String> {
    conn.execute(
        "INSERT INTO playlists(name, created_at, sort_pos)
         VALUES(?1, ?2, COALESCE((SELECT MAX(sort_pos) FROM playlists), 0) + 1)",
        params![name, now_secs()],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// 按远程歌单标识找本地播放列表（重复导入合并用）：
/// 优先远程 id；旧版本导入的列表没存远程 id，退化为同名/原始名匹配
pub fn find_playlist_by_remote(
    conn: &Connection,
    kind: &str,
    remote_pid: &str,
    name: &str,
) -> Option<i64> {
    let by_remote: Option<i64> = conn
        .query_row(
            "SELECT id FROM playlists WHERE remote_kind = ?1 AND remote_pid = ?2 ORDER BY id LIMIT 1",
            params![kind, remote_pid],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if by_remote.is_some() {
        return by_remote;
    }
    // 同名或原始名匹配（origin_name = 导入时记录的远程歌单名，
    // 列表被改名后仍能靠它认出）
    conn.query_row(
        "SELECT id FROM playlists
         WHERE remote_kind = '' AND (name = ?1 OR (origin_name != '' AND origin_name = ?1))
         ORDER BY id LIMIT 1",
        params![name],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// 记录/补全播放列表的远程歌单标识（同名匹配到的旧列表在此回填）
pub fn set_playlist_remote(conn: &Connection, id: i64, kind: &str, remote_pid: &str) {
    let _ = conn.execute(
        "UPDATE playlists SET remote_kind = ?2, remote_pid = ?3 WHERE id = ?1",
        params![id, kind, remote_pid],
    );
}

/// 补全播放列表的原始导入名（已设置过的不覆盖：用户改名后原值仍在）
pub fn set_playlist_origin(conn: &Connection, id: i64, name: &str) {
    if name.is_empty() {
        return;
    }
    let _ = conn.execute(
        "UPDATE playlists SET origin_name = ?2 WHERE id = ?1 AND origin_name = ''",
        params![id, name],
    );
}

pub fn delete_playlist(conn: &Connection, id: i64) {
    let _ = conn.execute("DELETE FROM playlists WHERE id = ?1", params![id]);
    let _ = conn.execute(
        "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
        params![id],
    );
}

pub fn delete_playlists(conn: &Connection, ids: &[i64]) {
    if ids.is_empty() {
        return;
    }
    match conn.unchecked_transaction() {
        Ok(tx) => {
            for &id in ids {
                let _ = tx.execute("DELETE FROM playlists WHERE id = ?1", params![id]);
                let _ = tx.execute(
                    "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                    params![id],
                );
            }
            if let Err(e) = tx.commit() {
                eprintln!("[db] delete_playlists commit 失败: {e}");
            }
        }
        Err(e) => {
            eprintln!("[db] delete_playlists 开启事务失败，回退逐个删除: {e}");
            for &id in ids {
                delete_playlist(conn, id);
            }
        }
    }
}

/// 重命名播放列表。远程导入的列表若还没记录原始导入名，先以当前名
///（即当初的导入名）回填 origin_name，再写入新名——改名不影响重导入合并。
pub fn rename_playlist(conn: &Connection, id: i64, name: &str) {
    let _ = conn.execute(
        "UPDATE playlists SET
           origin_name = CASE WHEN origin_name = '' AND remote_pid != '' THEN name ELSE origin_name END,
           name = ?2
         WHERE id = ?1",
        params![id, name],
    );
}

/// 播放列表手动排序：按传入的 id 序列重写 sort_pos（1 起）。
/// 单事务提交（千条列表拖一次排序不该产生上千个独立写事务），
/// 且 position 未变的行跳过写入
pub fn reorder_playlists(conn: &Connection, ids: &[i64]) {
    if ids.is_empty() {
        return;
    }
    let updates: Vec<(i64, i64)> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| ((i + 1) as i64, *id))
        .collect();
    if let Ok(tx) = conn.unchecked_transaction() {
        for (pos, id) in &updates {
            let _ = tx.execute(
                "UPDATE playlists SET sort_pos = ?1 WHERE id = ?2 AND sort_pos != ?1",
                params![pos, id],
            );
        }
        let _ = tx.commit();
    } else {
        for (pos, id) in &updates {
            let _ = conn.execute(
                "UPDATE playlists SET sort_pos = ?1 WHERE id = ?2",
                params![pos, id],
            );
        }
    }
}

pub fn add_online_to_playlist(
    conn: &Connection,
    pid: i64,
    kind: &str,
    rid: &str,
) -> Result<bool, String> {
    Ok(add_playlist_entry(conn, pid, kind, 0, rid))
}

pub fn add_to_playlist(conn: &Connection, pid: i64, tid: i64) -> Result<(), String> {
    let pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
            params![pid],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position) VALUES(?1, ?2, ?3)",
        params![pid, tid, pos],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_from_playlist(conn: &Connection, pid: i64, tid: i64) {
    // 在线条目的 track_id 是 0 占位：传 0 会匹配并删光歌单里所有在线
    // 条目。行级删除应走 remove_playlist_entry（按 rowid），这里守住 0 值
    if tid <= 0 {
        return;
    }
    let _ = conn.execute(
        "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
        params![pid, tid],
    );
}

// ---------- 播放列表条目（本地 + 在线混合） ----------

#[allow(dead_code)] // 保留：单列表条目读取（m3u 导出等单列表场景用）
#[derive(Debug, Clone)]
pub struct PlaylistEntryRow {
    pub rowid: i64,
    pub kind: String,
    pub track_id: i64,
    pub online_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration: f64,
    pub media_mid: String,
    pub vip: bool,
    /// 最近播放时间（unix 秒；“最近播放”合并排序用，0 = 无记录）
    pub last_played: i64,
    /// 收藏时间（unix 秒；“我喜欢”合并排序用，0 = 无记录）
    pub liked_at: i64,
}

pub fn playlist_entries(conn: &Connection, pid: i64) -> Vec<PlaylistEntryRow> {
    let mut stmt = match conn
        .prepare(
            "SELECT pt.rowid, pt.kind, pt.track_id, pt.online_id,
              COALESCE(t.title, ot.title, '') AS title,
              COALESCE(t.artist, ot.artist, '') AS artist,
              COALESCE(t.album, ot.album, '') AS album,
              COALESCE(t.cover, ot.cover, '') AS cover,
              COALESCE(t.duration, ot.duration_ms / 1000.0, 0) AS duration,
              COALESCE(ot.media_mid, '') AS media_mid,
              COALESCE(ot.vip, 0) AS vip,
              COALESCE(st.last_played, ot.last_played, 0) AS last_played,
              COALESCE(l.liked_at, lo.liked_at, 0) AS liked_at
             FROM playlist_tracks pt
             LEFT JOIN tracks t ON pt.kind = 'local' AND t.id = pt.track_id
             LEFT JOIN stats st ON pt.kind = 'local' AND st.track_id = pt.track_id
             LEFT JOIN online_tracks ot ON pt.kind != 'local' AND ot.kind = pt.kind AND ot.rid = pt.online_id
             LEFT JOIN liked l ON pt.kind = 'local' AND l.track_id = pt.track_id
             LEFT JOIN liked_online lo ON pt.kind != 'local' AND lo.kind = pt.kind AND lo.rid = pt.online_id
             WHERE pt.playlist_id = ?1
             ORDER BY pt.position, pt.rowid",
        )
    {
        Ok(s) => s,
        Err(e) => {
            // 读取失败时明确日志：列表“空但导入成功”这类表象的根因都在这里
            eprintln!("[db] 读取播放列表条目失败 (playlist={pid}): {e}");
            return vec![];
        }
    };
    stmt.query_map(params![pid], |r| {
        Ok(PlaylistEntryRow {
            rowid: r.get(0)?,
            kind: r.get(1)?,
            track_id: r.get(2)?,
            online_id: r.get(3)?,
            title: r.get(4)?,
            artist: r.get(5)?,
            album: r.get(6)?,
            cover: r.get(7)?,
            duration: r.get(8)?,
            media_mid: r.get(9)?,
            vip: r.get::<_, i64>(10)? != 0,
            last_played: r.get::<_, i64>(11).unwrap_or(0),
            liked_at: r.get::<_, i64>(12).unwrap_or(0),
        })
    })
    .map(|rows| rows.filter_map(|r| r.ok()).collect())
    .unwrap_or_default()
}

/// 追加条目到播放列表末尾；已存在（主键冲突）时跳过。
/// 返回是否真的新增（导入合并时的“新增 N 首”计数用）
pub fn add_playlist_entry(
    conn: &Connection,
    pid: i64,
    kind: &str,
    track_id: i64,
    online_id: &str,
) -> bool {
    let pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
            params![pid],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, kind, online_id) VALUES(?1,?2,?3,?4,?5)",
        params![pid, track_id, pos, kind, online_id],
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

pub fn remove_playlist_entry(conn: &Connection, rowid: i64) {
    let _ = conn.execute(
        "DELETE FROM playlist_tracks WHERE rowid = ?1",
        params![rowid],
    );
}

pub fn remove_playlist_entries(conn: &Connection, rowids: &[i64]) {
    if rowids.is_empty() {
        return;
    }
    match conn.unchecked_transaction() {
        Ok(tx) => {
            for &rowid in rowids {
                let _ = tx.execute(
                    "DELETE FROM playlist_tracks WHERE rowid = ?1",
                    params![rowid],
                );
            }
            if let Err(e) = tx.commit() {
                eprintln!("[db] remove_playlist_entries commit 失败: {e}");
            }
        }
        Err(e) => {
            eprintln!("[db] remove_playlist_entries 开启事务失败，回退逐条删除: {e}");
            for &rowid in rowids {
                remove_playlist_entry(conn, rowid);
            }
        }
    }
}

// ---------- 手动排序（“资料库/我喜欢”共用；播放列表走 playlist_tracks.position） ----------

/// 保存一份列表的完整手动顺序（全量覆盖，行 key 序列即顺序）。
/// list: "library" | "liked"；row_key: 本地 "track:<id>" / 在线 "netease:<rid>" / "qq:<rid>"
///（与 unavailable 键的格式一致）。未包含的 key（新入库/新收藏）自动排到已排序项之后。
pub fn save_manual_order(conn: &Connection, list: &str, keys: &[String]) {
    // DELETE 必须与写入同事务：进程在 DELETE 后中断会让用户的整份手动
    // 排序被清空且不可恢复
    let tx = match conn.unchecked_transaction() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("[db] 手动排序事务失败: {e}");
            return;
        }
    };
    if let Err(e) = tx.execute("DELETE FROM manual_order WHERE list = ?1", params![list]) {
        eprintln!("[db] 清空旧手动排序失败: {e}");
        return;
    }
    for (i, k) in keys.iter().enumerate() {
        let _ = tx.execute(
            "INSERT OR REPLACE INTO manual_order(list, row_key, pos) VALUES(?1, ?2, ?3)",
            params![list, k, (i + 1) as i64],
        );
    }
    if let Err(e) = tx.commit() {
        eprintln!("[db] 保存手动排序失败: {e}");
    }
}

/// 读手动排序（row_key → 序号，1 起；无记录的 key 视为 0，排已排序项之后）
pub fn manual_order_map(conn: &Connection, list: &str) -> std::collections::HashMap<String, i64> {
    let mut out = std::collections::HashMap::new();
    let mut stmt = match conn.prepare("SELECT row_key, pos FROM manual_order WHERE list = ?1") {
        Ok(s) => s,
        Err(_) => return out,
    };
    let rows: Vec<(String, i64)> = stmt
        .query_map(params![list], |r| Ok((r.get(0)?, r.get(1)?)))
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();
    for (k, p) in rows {
        out.insert(k, p);
    }
    out
}

/// 播放列表条目手动排序：按给定 rowid 序列重写 position（全量覆盖）。
/// 前端总是提交整份序列（含搜索时不可见的行），未提到的行保持原位。
/// 单事务提交，position 未变的行跳过写入
pub fn reorder_playlist(conn: &Connection, pid: i64, rowids: &[i64]) {
    if rowids.is_empty() {
        return;
    }
    let updates: Vec<(i64, i64)> = rowids
        .iter()
        .enumerate()
        .map(|(i, rid)| ((i + 1) as i64, *rid))
        .collect();
    if let Ok(tx) = conn.unchecked_transaction() {
        for (pos, rid) in &updates {
            let _ = tx.execute(
                "UPDATE playlist_tracks SET position = ?3
                 WHERE rowid = ?2 AND playlist_id = ?1 AND position != ?3",
                params![pid, rid, pos],
            );
        }
        let _ = tx.commit();
    } else {
        for (pos, rid) in &updates {
            let _ = conn.execute(
                "UPDATE playlist_tracks SET position = ?3 WHERE rowid = ?2 AND playlist_id = ?1",
                params![pid, rid, pos],
            );
        }
    }
}

/// 在线歌单导入的归一化条目（各平台曲目 → 此结构 → 统一入库）
pub struct OnlineTrackRow {
    pub rid: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration_ms: i64,
    /// QQ 存 media_mid；酷狗存 album_audio_id 字符串（恢复播放时带全取链参数）
    pub media_mid: String,
    pub vip: bool,
}

/// 在线歌单导入的公共入库流程：按远程 id 查找/创建本地歌单 → 单事务内
/// 批量 upsert 在线条目并追加（已存在的去重跳过），返回 (歌单 id, 本次新增条数)。
pub fn import_online_tracks(
    conn: &Connection,
    kind: &str,
    remote_pid: &str,
    name: &str,
    tracks: &[OnlineTrackRow],
) -> Result<(i64, i64), String> {
    let pid = match find_playlist_by_remote(conn, kind, remote_pid, name) {
        Some(id) => id,
        None => create_playlist(conn, name)?,
    };
    set_playlist_remote(conn, pid, kind, remote_pid);
    set_playlist_origin(conn, pid, name);
    if tracks.is_empty() {
        return Ok((pid, 0));
    }
    match conn.unchecked_transaction() {
        Ok(tx) => {
            for t in tracks {
                super::upsert_online_track(
                    &tx,
                    kind,
                    &t.rid,
                    &t.title,
                    &t.artist,
                    &t.album,
                    &t.cover,
                    t.duration_ms,
                    &t.media_mid,
                    t.vip,
                );
            }
            let mut pos: i64 = tx
                .query_row(
                    "SELECT COALESCE(MAX(position), 0) FROM playlist_tracks WHERE playlist_id = ?1",
                    params![pid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let mut added = 0i64;
            for t in tracks {
                pos += 1;
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, kind, online_id)
                         VALUES(?1, 0, ?2, ?3, ?4)",
                        params![pid, pos, kind, t.rid],
                    )
                    .map(|n| n > 0)
                    .unwrap_or(false);
                if inserted {
                    added += 1;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok((pid, added))
        }
        Err(e) => {
            eprintln!("[db] 导入事务开启失败，回退逐条写入: {e}");
            let mut added = 0i64;
            for t in tracks {
                super::upsert_online_track(
                    conn,
                    kind,
                    &t.rid,
                    &t.title,
                    &t.artist,
                    &t.album,
                    &t.cover,
                    t.duration_ms,
                    &t.media_mid,
                    t.vip,
                );
                if super::add_online_to_playlist(conn, pid, kind, &t.rid)? {
                    added += 1;
                }
            }
            Ok((pid, added))
        }
    }
}
