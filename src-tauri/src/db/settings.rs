//! 应用设置键值与歌词缓存表读写。

use rusqlite::{params, Connection, OptionalExtension};

// ---------- settings ----------

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) {
    let _ = conn.execute(
        "INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        params![key, value],
    );
}

// ---------- lyrics_cache（在线歌词缓存：逐字/翻译近乎静态，命中免网络往返） ----------

pub fn get_lyrics_cache(conn: &Connection, kind: &str, rid: &str) -> Option<String> {
    conn.query_row(
        "SELECT payload FROM lyrics_cache WHERE kind = ?1 AND rid = ?2",
        params![kind, rid],
        |r| r.get(0),
    )
    .ok()
}

pub fn set_lyrics_cache(conn: &Connection, kind: &str, rid: &str, payload: &str) {
    let _ = conn.execute(
        "INSERT INTO lyrics_cache(kind, rid, payload) VALUES(?1, ?2, ?3)
         ON CONFLICT(kind, rid) DO UPDATE SET payload = excluded.payload",
        params![kind, rid, payload],
    );
    // 容量封顶：逐字歌词单条可达几十 KB，只增不删会无限膨胀。
    // 按 rowid 升序淘汰（首插顺序，已缓存的重复写入不重置热度，近似 LRU）
    let _ = conn.execute(
        "DELETE FROM lyrics_cache WHERE rowid IN (
           SELECT rowid FROM lyrics_cache ORDER BY rowid DESC LIMIT -1 OFFSET 2000
         )",
        [],
    );
}

pub fn delete_lyrics_cache(conn: &Connection, kind: &str, rid: &str) {
    let _ = conn.execute(
        "DELETE FROM lyrics_cache WHERE kind = ?1 AND rid = ?2",
        params![kind, rid],
    );
}

/// 查询本地曲目匹配歌词所需的基础元数据：(path, lrc_path, title, artist, duration_sec)
pub fn get_track_lyric_info(
    conn: &Connection,
    track_id: i64,
) -> Option<(String, Option<String>, String, String, f64)> {
    conn.query_row(
        "SELECT path, lrc_path, title, artist, duration FROM tracks WHERE id = ?1",
        params![track_id],
        |r| {
            let lrc: Option<String> = r.get(1)?;
            let lrc = lrc.filter(|s| !s.is_empty());
            Ok((r.get(0)?, lrc, r.get(2)?, r.get(3)?, r.get(4)?))
        },
    )
    .ok()
}
