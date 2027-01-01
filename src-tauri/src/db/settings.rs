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
    if let Err(e) = save_setting(conn, key, value) {
        eprintln!("[db] failed to save setting {key}: {e}");
    }
}

pub fn save_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- lyrics_cache（在线歌词缓存：逐字/翻译近乎静态，命中免网络往返） ----------

/// 在线曲源对应的 `lyrics_cache.kind` 版本化命名空间。
/// 由各平台歌词命令与 `monitor` 预载共同调用，防止读写命名空间错位。
pub fn online_lyrics_cache_kind(kind: &str) -> &str {
    match kind {
        "qq" => "qq4",
        "netease" => "netease3",
        "kugou" => "kugou3",
        other => other,
    }
}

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
           SELECT rowid FROM lyrics_cache WHERE kind != 'local_manual' ORDER BY rowid DESC LIMIT -1 OFFSET 2000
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

/// 清理全部自动缓存歌词（在线各源 + 本地自动匹配），保留用户手动指定的 `local_manual`
pub fn clear_auto_lyrics_cache(conn: &Connection) -> u32 {
    conn.execute("DELETE FROM lyrics_cache WHERE kind != 'local_manual'", [])
        .map(|n| n as u32)
        .unwrap_or(0)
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
#[test]
fn manual_lyrics_survive_automatic_eviction() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(super::SCHEMA).unwrap();
    super::migrate(&db);
    set_lyrics_cache(&db, "local_manual", "saved", "mine");
    for id in 0..=2000 {
        set_lyrics_cache(&db, "auto", &id.to_string(), "auto");
    }
    assert_eq!(
        get_lyrics_cache(&db, "local_manual", "saved").as_deref(),
        Some("mine")
    );
    assert_eq!(get_lyrics_cache(&db, "auto", "0"), None);
    assert!(get_lyrics_cache(&db, "auto", "1").is_some());
}
