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
/// 旧版缺远程 ID 时仅匹配有唯一导入来源的条目，不能接管自建歌单。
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
    conn.query_row(
        "SELECT MIN(id) FROM playlists
         WHERE remote_kind = '' AND remote_pid = '' AND origin_name != '' AND origin_name = ?1
         HAVING COUNT(*) = 1",
        params![name],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn delete_playlist(conn: &Connection, id: i64) -> Result<(), String> {
    delete_playlists(conn, &[id])
}

pub fn delete_playlists(conn: &Connection, ids: &[i64]) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for id in ids {
        tx.execute("DELETE FROM playlist_tracks WHERE playlist_id=?1", [id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM playlists WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// 重命名播放列表。远程导入的列表若还没记录原始导入名，先以当前名
///（即当初的导入名）回填 origin_name，再写入新名——改名不影响重导入合并。
pub fn rename_playlist(conn: &Connection, id: i64, name: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE playlists SET
           origin_name = CASE WHEN origin_name = '' AND remote_pid != '' THEN name ELSE origin_name END,
           name = ?2
         WHERE id = ?1",
        params![id, name],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

/// 播放列表手动排序：按传入的 id 序列重写 sort_pos（1 起）。
/// 单事务提交（千条列表拖一次排序不该产生上千个独立写事务），
/// 且 position 未变的行跳过写入
pub fn reorder_playlists(conn: &Connection, ids: &[i64]) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let updates: Vec<(i64, i64)> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| ((i + 1) as i64, *id))
        .collect();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for (pos, id) in &updates {
        tx.execute(
            "UPDATE playlists SET sort_pos = ?1 WHERE id = ?2 AND sort_pos != ?1",
            params![pos, id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn add_online_to_playlist(
    conn: &Connection,
    pid: i64,
    kind: &str,
    rid: &str,
) -> Result<bool, String> {
    add_playlist_entry(conn, pid, kind, 0, rid)
}

pub fn add_to_playlist(conn: &Connection, pid: i64, tid: i64) -> Result<(), String> {
    let pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
            params![pid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position) VALUES(?1, ?2, ?3)",
        params![pid, tid, pos],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_from_playlist(conn: &Connection, pid: i64, tid: i64) -> Result<(), String> {
    // 在线条目的 track_id 是 0 占位：传 0 会匹配并删光歌单里所有在线
    // 条目。行级删除应走 remove_playlist_entry（按 rowid），这里守住 0 值
    if tid <= 0 {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
        params![pid, tid],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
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
) -> Result<bool, String> {
    let pos: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
            params![pid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, kind, online_id) VALUES(?1,?2,?3,?4,?5)",
        params![pid, track_id, pos, kind, online_id],
    )
    .map(|n| n > 0)
    .map_err(|e| e.to_string())
}

pub fn remove_playlist_entry(conn: &Connection, rowid: i64) -> Result<(), String> {
    conn.execute(
        "DELETE FROM playlist_tracks WHERE rowid = ?1",
        params![rowid],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_playlist_entries(conn: &Connection, rowids: &[i64]) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for &rowid in rowids {
        remove_playlist_entry(&tx, rowid)?;
    }
    tx.commit().map_err(|e| e.to_string())
}

// ---------- 手动排序（“资料库/我喜欢”共用；播放列表走 playlist_tracks.position） ----------

/// 保存一份列表的完整手动顺序（全量覆盖，行 key 序列即顺序）。
/// list: "library" | "liked"；row_key: 本地 "track:<id>" / 在线 "netease:<rid>" / "qq:<rid>"
///（与 unavailable 键的格式一致）。未包含的 key（新入库/新收藏）自动排到已排序项之后。
pub fn save_manual_order(conn: &Connection, list: &str, keys: &[String]) -> Result<(), String> {
    // DELETE 必须与写入同事务：进程在 DELETE 后中断会让用户的整份手动
    // 排序被清空且不可恢复
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM manual_order WHERE list = ?1", params![list])
        .map_err(|e| e.to_string())?;
    for (i, k) in keys.iter().enumerate() {
        tx.execute(
            "INSERT OR REPLACE INTO manual_order(list, row_key, pos) VALUES(?1, ?2, ?3)",
            params![list, k, (i + 1) as i64],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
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
pub fn reorder_playlist(conn: &Connection, pid: i64, rowids: &[i64]) -> Result<(), String> {
    if rowids.is_empty() {
        return Ok(());
    }
    let updates: Vec<(i64, i64)> = rowids
        .iter()
        .enumerate()
        .map(|(i, rid)| ((i + 1) as i64, *rid))
        .collect();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for (pos, rid) in &updates {
        tx.execute(
            "UPDATE playlist_tracks SET position = ?3
                 WHERE rowid = ?2 AND playlist_id = ?1 AND position != ?3",
            params![pid, rid, pos],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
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
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let pid = match find_playlist_by_remote(&tx, kind, remote_pid, name) {
        Some(id) => id,
        None => create_playlist(&tx, name)?,
    };
    tx.execute(
        "UPDATE playlists SET remote_kind=?2, remote_pid=?3,
        origin_name=CASE WHEN origin_name='' THEN ?4 ELSE origin_name END WHERE id=?1",
        params![pid, kind, remote_pid, name],
    )
    .map_err(|e| e.to_string())?;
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
        )?;
    }
    let mut pos: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(position), 0) FROM playlist_tracks WHERE playlist_id = ?1",
            params![pid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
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
            .map_err(|e| e.to_string())?;
        if inserted {
            added += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok((pid, added))
}
