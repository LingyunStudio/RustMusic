//! 自定义在线音源、在线曲目归档、最近播放、喜欢与已下载记录表读写。

use rusqlite::{params, Connection, OptionalExtension};

use crate::models::SourceItem;

use super::now_secs;
use super::playlists::PlaylistEntryRow;

// ---------- sources ----------

pub fn list_sources(conn: &Connection) -> Vec<SourceItem> {
    let mut stmt =
        match conn.prepare("SELECT id, url, title, created_at FROM sources ORDER BY id DESC") {
            Ok(s) => s,
            Err(_) => return vec![],
        };
    stmt.query_map([], |r| {
        Ok(SourceItem {
            id: r.get(0)?,
            url: r.get(1)?,
            title: r.get(2)?,
            created_at: r.get(3)?,
        })
    })
    .map(|rows| rows.filter_map(|r| r.ok()).collect())
    .unwrap_or_default()
}

pub fn add_source(conn: &Connection, url: &str, title: &str) -> Result<i64, String> {
    conn.execute(
        "INSERT OR IGNORE INTO sources(url, title, created_at) VALUES(?1, ?2, ?3)",
        params![url, title, now_secs()],
    )
    .map_err(|e| e.to_string())?;
    conn.query_row("SELECT id FROM sources WHERE url = ?1", params![url], |r| {
        r.get(0)
    })
    .map_err(|e| e.to_string())
}

/// 按 URL 查音源（url 有 UNIQUE 索引，查重一条走索引即可，无需全表拉取）
pub fn get_source_by_url(conn: &Connection, url: &str) -> Option<SourceItem> {
    conn.query_row(
        "SELECT id, url, title, created_at FROM sources WHERE url = ?1",
        params![url],
        |r| {
            Ok(SourceItem {
                id: r.get(0)?,
                url: r.get(1)?,
                title: r.get(2)?,
                created_at: r.get(3)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
}

/// 已下载的在线曲目（下载历史视图）：按入库序倒序
pub fn downloaded_online_list(conn: &Connection) -> Vec<PlaylistEntryRow> {
    let mut stmt = match conn.prepare(
        "SELECT kind, rid, title, artist, album, cover, duration_ms, media_mid, vip,
          COALESCE((SELECT t.id FROM tracks t WHERE t.path=online_tracks.download_path AND t.missing=0),0)
         FROM online_tracks WHERE downloaded = 1 ORDER BY id DESC",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    stmt.query_map([], |r| {
        Ok(PlaylistEntryRow {
            rowid: 0,
            kind: r.get(0)?,
            track_id: r.get(9)?,
            online_id: r.get(1)?,
            title: r.get(2)?,
            artist: r.get(3)?,
            album: r.get(4)?,
            cover: r.get(5)?,
            duration: r.get::<_, i64>(6).unwrap_or(0) as f64 / 1000.0,
            media_mid: r.get(7)?,
            vip: r.get::<_, i64>(8)? != 0,
            last_played: 0,
            liked_at: 0,
        })
    })
    .map(|rows| rows.filter_map(|x| x.ok()).collect())
    .unwrap_or_default()
}

pub fn delete_source(conn: &Connection, id: i64) {
    let _ = conn.execute("DELETE FROM sources WHERE id = ?1", params![id]);
}

pub fn get_source(conn: &Connection, id: i64) -> Option<SourceItem> {
    conn.query_row(
        "SELECT id, url, title, created_at FROM sources WHERE id = ?1",
        params![id],
        |r| {
            Ok(SourceItem {
                id: r.get(0)?,
                url: r.get(1)?,
                title: r.get(2)?,
                created_at: r.get(3)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
}

pub fn update_source_title(conn: &Connection, id: i64, title: &str) {
    let _ = conn.execute(
        "UPDATE sources SET title = ?2 WHERE id = ?1",
        params![id, title],
    );
}

// ---------- 在线曲目（网易云 / QQ 音乐条目入库） ----------

pub fn upsert_online_track(
    conn: &Connection,
    kind: &str,
    rid: &str,
    title: &str,
    artist: &str,
    album: &str,
    cover: &str,
    duration_ms: i64,
    media_mid: &str,
    vip: bool,
) -> Result<(), String> {
    // “缺省不覆盖”：收藏/加歌单等不带完整元数据的调用（Option 全部
    // unwrap_or_default 后进来）不能清掉播放/导入路径写入的完整数据
    //（时长归零、封面丢失、QQ 的 media_mid 清空会导致后续取链失败）。
    // 播放路径总是带全量字段，行为不变。
    conn.execute(
        "INSERT INTO online_tracks(kind, rid, title, artist, album, cover, duration_ms, media_mid, vip)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(kind, rid) DO UPDATE SET
           title=COALESCE(NULLIF(excluded.title,''), online_tracks.title),
           artist=COALESCE(NULLIF(excluded.artist,''), online_tracks.artist),
           album=COALESCE(NULLIF(excluded.album,''), online_tracks.album),
           cover=COALESCE(NULLIF(excluded.cover,''), online_tracks.cover),
           duration_ms=CASE WHEN excluded.duration_ms > 0 THEN excluded.duration_ms ELSE online_tracks.duration_ms END,
           media_mid=COALESCE(NULLIF(excluded.media_mid,''), online_tracks.media_mid),
           vip=CASE WHEN excluded.vip THEN 1 ELSE online_tracks.vip END",
        params![kind, rid, title, artist, album, cover, duration_ms, media_mid, vip as i64],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

/// 记录在线曲目播放（未入库的自动补录元数据，供“最近播放”显示）；
/// INSERT OR IGNORE：已存在（如之前收藏过）不覆盖其 vip/封面等元数据
pub fn record_play_online(
    conn: &Connection,
    kind: &str,
    rid: &str,
    title: &str,
    artist: &str,
    album: &str,
    cover: &str,
    duration_ms: i64,
    media_mid: &str,
    vip: bool,
) {
    if let Err(e) = conn.execute(
        "INSERT INTO online_tracks(kind, rid, title, artist, album, cover, duration_ms, media_mid, vip, last_played, play_count)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1)
         ON CONFLICT(kind, rid) DO UPDATE SET last_played = excluded.last_played, play_count = play_count + 1",
        params![kind, rid, title, artist, album, cover, duration_ms, media_mid, vip as i64, now_secs()],
    ) {
        eprintln!("[db] 记录在线播放失败 (kind={kind}, rid={rid}): {e}");
    }
}

/// “最近播放”的在线曲目部分（有播放记录的），按最近播放时间倒序
pub fn recent_online_list(conn: &Connection, limit: i64) -> Vec<PlaylistEntryRow> {
    let mut stmt = match conn.prepare(
        "SELECT kind, rid, title, artist, album, cover, duration_ms, media_mid, vip, last_played
         FROM online_tracks
         WHERE last_played > 0
         ORDER BY last_played DESC
         LIMIT ?1",
    ) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[db] 读取在线最近播放失败: {e}");
            return vec![];
        }
    };
    stmt.query_map([limit], |r| {
        Ok(PlaylistEntryRow {
            rowid: 0,
            kind: r.get(0)?,
            track_id: 0,
            online_id: r.get(1)?,
            title: r.get(2)?,
            artist: r.get(3)?,
            album: r.get(4)?,
            cover: r.get(5)?,
            duration: r.get::<_, i64>(6).unwrap_or(0) as f64 / 1000.0,
            media_mid: r.get(7)?,
            vip: r.get::<_, i64>(8)? != 0,
            last_played: r.get::<_, i64>(9).unwrap_or(0),
            liked_at: 0,
        })
    })
    .map(|rows| rows.filter_map(|x| x.ok()).collect())
    .unwrap_or_default()
}

// ---------- 在线喜欢（轻量引用，不下载） ----------

pub fn like_online_track(conn: &Connection, kind: &str, rid: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO liked_online(kind, rid, liked_at) VALUES(?1, ?2, ?3)",
        params![kind, rid, now_secs()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn unlike_online_track(conn: &Connection, kind: &str, rid: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM liked_online WHERE kind = ?1 AND rid = ?2",
        params![kind, rid],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn liked_online_list(conn: &Connection) -> Vec<PlaylistEntryRow> {
    let mut stmt = match conn.prepare(
        "SELECT l.kind, l.rid,
                COALESCE(ot.title, ''), COALESCE(ot.artist, ''), COALESCE(ot.album, ''),
                COALESCE(ot.cover, ''), COALESCE(ot.duration_ms, 0),
                COALESCE(ot.media_mid, ''), COALESCE(ot.vip, 0), l.liked_at
         FROM liked_online l
         LEFT JOIN online_tracks ot ON ot.kind = l.kind AND ot.rid = l.rid
         ORDER BY l.liked_at DESC, l.rowid DESC",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    stmt.query_map([], |r| {
        Ok(PlaylistEntryRow {
            rowid: 0,
            kind: r.get(0)?,
            track_id: 0,
            online_id: r.get(1)?,
            title: r.get(2)?,
            artist: r.get(3)?,
            album: r.get(4)?,
            cover: r.get(5)?,
            duration: r.get::<_, i64>(6).unwrap_or(0) as f64 / 1000.0,
            media_mid: r.get(7)?,
            vip: r.get::<_, i64>(8)? != 0,
            last_played: 0,
            liked_at: r.get::<_, i64>(9).unwrap_or(0),
        })
    })
    .map(|rows| rows.filter_map(|x| x.ok()).collect())
    .unwrap_or_default()
}

#[allow(dead_code)]
pub fn is_liked_online(conn: &Connection, kind: &str, rid: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM liked_online WHERE kind = ?1 AND rid = ?2",
        params![kind, rid],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn mark_online_downloaded(
    conn: &Connection,
    kind: &str,
    rid: &str,
    path: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE online_tracks SET downloaded = 1, download_path = ?3 WHERE kind = ?1 AND rid = ?2",
        params![kind, rid, path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 取在线条目存的封面 URL
pub fn get_online_cover(conn: &Connection, kind: &str, rid: &str) -> Option<String> {
    conn.query_row(
        "SELECT cover FROM online_tracks WHERE kind = ?1 AND rid = ?2",
        params![kind, rid],
        |r| r.get(0),
    )
    .ok()
    .filter(|s: &String| !s.is_empty())
}
