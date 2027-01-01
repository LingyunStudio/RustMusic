//! SQLite 持久化层：建表/迁移 + 按领域拆分的子模块，统一通过 `db::*` 对外暴露。

mod online;
mod playlists;
mod settings;
mod tracks;

pub use online::*;
pub use playlists::*;
pub use settings::*;
pub use tracks::*;

use std::path::Path;

use rusqlite::{params, Connection};

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
-- WAL 模式的推荐档位：掉电最多丢最后一次事务、不损坏库；写提交不再逐条 fsync
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  album_artist TEXT NOT NULL DEFAULT '',
  track_no INTEGER NOT NULL DEFAULT 0,
  disc INTEGER NOT NULL DEFAULT 0,
  year INTEGER NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  format TEXT NOT NULL DEFAULT '',
  bitrate INTEGER NOT NULL DEFAULT 0,
  sample_rate INTEGER NOT NULL DEFAULT 0,
  bit_depth INTEGER NOT NULL DEFAULT 0,
  cover TEXT NOT NULL DEFAULT '',
  lrc_path TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  remote_kind TEXT NOT NULL DEFAULT '',
  remote_pid TEXT NOT NULL DEFAULT '',
  origin_name TEXT NOT NULL DEFAULT '',
  sort_pos INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'local',
  online_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (playlist_id, kind, online_id, track_id)
);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS stats (
  track_id INTEGER PRIMARY KEY,
  play_count INTEGER NOT NULL DEFAULT 0,
  last_played INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS liked (
  track_id INTEGER PRIMARY KEY,
  liked_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS online_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  rid TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  cover TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  media_mid TEXT NOT NULL DEFAULT '',
  vip INTEGER NOT NULL DEFAULT 0,
  downloaded INTEGER NOT NULL DEFAULT 0,
  download_path TEXT NOT NULL DEFAULT '',
  last_played INTEGER NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(kind, rid)
);
CREATE TABLE IF NOT EXISTS liked_online (
  rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  rid TEXT NOT NULL,
  liked_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(kind, rid)
);
-- “资料库/我喜欢”的手动排序（列表 key + 行 key → 序号）；
-- 播放列表不用它（playlist_tracks 自带 position 列）
CREATE TABLE IF NOT EXISTS lyrics_cache (
  kind TEXT NOT NULL,
  rid TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (kind, rid)
);
CREATE TABLE IF NOT EXISTS manual_order (
  list TEXT NOT NULL,
  row_key TEXT NOT NULL,
  pos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (list, row_key)
);
"#;

// playlist_tracks 的 kind/online_id 列为渐进迁移（旧库自动补列）
pub fn migrate(conn: &Connection) {
    // 逐条补列：列已存在是预期情况（“duplicate column”），必须跳过继续；
    // 若放进一个 execute_batch，第一条失败会中止整批，后续列永远补不上
    // （线上曾因此停留在旧 schema：playlist_entries/recent_online_list
    //  查询 last_played/missing 静默失败，歌单条目与最近播放全空）
    add_column_if_missing(
        conn,
        "online_tracks",
        "download_path",
        "ALTER TABLE online_tracks ADD COLUMN download_path TEXT NOT NULL DEFAULT ''",
    );
    add_column_if_missing(
        conn,
        "online_tracks",
        "downloaded",
        "ALTER TABLE online_tracks ADD COLUMN downloaded INTEGER NOT NULL DEFAULT 0",
    );
    add_column_if_missing(
        conn,
        "tracks",
        "missing",
        "ALTER TABLE tracks ADD COLUMN missing INTEGER NOT NULL DEFAULT 0",
    );
    add_column_if_missing(
        conn,
        "online_tracks",
        "last_played",
        "ALTER TABLE online_tracks ADD COLUMN last_played INTEGER NOT NULL DEFAULT 0",
    );
    add_column_if_missing(
        conn,
        "online_tracks",
        "play_count",
        "ALTER TABLE online_tracks ADD COLUMN play_count INTEGER NOT NULL DEFAULT 0",
    );
    add_column_if_missing(
        conn,
        "liked",
        "liked_at",
        "ALTER TABLE liked ADD COLUMN liked_at INTEGER NOT NULL DEFAULT 0",
    );
    // playlists 的远程歌单标识（netease/qq 的歌单 id）：重复导入时按它合并进
    // 已有列表，而不是再建一个同名列表
    add_column_if_missing(
        conn,
        "playlists",
        "remote_kind",
        "ALTER TABLE playlists ADD COLUMN remote_kind TEXT NOT NULL DEFAULT ''",
    );
    add_column_if_missing(
        conn,
        "playlists",
        "remote_pid",
        "ALTER TABLE playlists ADD COLUMN remote_pid TEXT NOT NULL DEFAULT ''",
    );
    // 播放列表的原始导入名：改名后仍能知道它来自哪个远程歌单（重导入合并、
    // 界面提示用）
    add_column_if_missing(
        conn,
        "playlists",
        "origin_name",
        "ALTER TABLE playlists ADD COLUMN origin_name TEXT NOT NULL DEFAULT ''",
    );
    // 播放列表手动排序位（侧边栏长按拖动调序）：旧行回填为 id，保持原顺序
    add_column_if_missing(
        conn,
        "playlist_tracks",
        "kind",
        "ALTER TABLE playlist_tracks ADD COLUMN kind TEXT NOT NULL DEFAULT 'local'",
    );
    add_column_if_missing(
        conn,
        "playlist_tracks",
        "online_id",
        "ALTER TABLE playlist_tracks ADD COLUMN online_id TEXT NOT NULL DEFAULT ''",
    );
    add_column_if_missing(
        conn,
        "playlists",
        "sort_pos",
        "ALTER TABLE playlists ADD COLUMN sort_pos INTEGER NOT NULL DEFAULT 0",
    );
    let _ = conn.execute("UPDATE playlists SET sort_pos = id WHERE sort_pos = 0", []);
    // 历史酷狗时长没有来源标识，无法仅凭数值区分旧单位错误和正常长音频。
    // 由后续同步的权威元数据更新，不能每次启动按阈值修改。
    // playlist_tracks 旧主键 (playlist_id, track_id) 会吞掉同列表的多个在线条目
    // （track_id 恒为 0），检测旧结构并重建为 (playlist_id, kind, online_id, track_id)
    let old_pk: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='playlist_tracks'",
            [],
            |r| r.get(0),
        )
        .ok();
    let needs_rebuild = old_pk
        .as_deref()
        .map(|sql| sql.contains("PRIMARY KEY (playlist_id, track_id)"))
        .unwrap_or(false);
    if needs_rebuild {
        // 使用 rusqlite 事务对象：任意语句失败时 Drop 自动 ROLLBACK，避免裸 BEGIN 泄漏挂起事务
        if let Ok(tx) = conn.unchecked_transaction() {
            let res = tx.execute_batch(
                "CREATE TABLE playlist_tracks_new (
                   playlist_id INTEGER NOT NULL,
                   track_id INTEGER NOT NULL,
                   position INTEGER NOT NULL DEFAULT 0,
                   kind TEXT NOT NULL DEFAULT 'local',
                   online_id TEXT NOT NULL DEFAULT '',
                   PRIMARY KEY (playlist_id, kind, online_id, track_id)
                 );
                 INSERT OR IGNORE INTO playlist_tracks_new
                   (playlist_id, track_id, position, kind, online_id)
                 SELECT playlist_id, track_id, position,
                   COALESCE(NULLIF(kind, ''), 'local'), COALESCE(online_id, '')
                 FROM playlist_tracks;
                 DROP TABLE playlist_tracks;
                 ALTER TABLE playlist_tracks_new RENAME TO playlist_tracks;",
            );
            if let Err(e) = res.and_then(|_| tx.commit()) {
                eprintln!("[db] 重建 playlist_tracks 失败（已回滚）: {e}");
            }
        }
    }
    // 索引放在表重建之后：避免 DROP TABLE playlist_tracks 把刚建好的 idx_pt_track 一并删掉
    let _ = conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_pt_track ON playlist_tracks(track_id, kind);
         CREATE INDEX IF NOT EXISTS idx_pt_playlist_pos ON playlist_tracks(playlist_id, position);
         CREATE INDEX IF NOT EXISTS idx_liked_online_at ON liked_online(liked_at DESC);
         CREATE INDEX IF NOT EXISTS idx_ot_last_played ON online_tracks(last_played);
         CREATE INDEX IF NOT EXISTS idx_ot_downloaded ON online_tracks(downloaded);",
    );
    // 清理已废弃的旧版在线歌词缓存（qq/qq2/netease/kugou 已升级命名空间以补齐官方译文并修复
    // QRC 含双引号截断问题，清除旧条目可避免长期占满 2000 条全局缓存配额）
    let _ = conn.execute(
        "DELETE FROM lyrics_cache WHERE kind IN ('qq', 'qq2', 'qq3', 'netease', 'netease2', 'kugou', 'kugou2')",
        [],
    );
}

/// ALTER TABLE ... ADD COLUMN，列已存在时静默跳过（幂等迁移）
fn add_column_if_missing(conn: &Connection, table: &str, column: &str, alter: &str) {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2",
            params![table, column],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if !exists {
        if let Err(e) = conn.execute_batch(alter) {
            eprintln!("[db] 迁移补列失败 {table}.{column}: {e}");
        }
    }
}

pub fn init(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    // busy_timeout 兜底写锁竞争（WAL 下写-写冲突时等待而非立刻报 SQLITE_BUSY）
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    migrate(&conn);
    Ok(conn)
}

pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod migration_tests {
    use super::*;

    /// 线上曾出现的旧 schema：online_tracks 只有 downloaded（无 last_played/play_count），
    /// tracks 无 missing——migrate() 曾因 execute_batch 首条失败而整批中止，后续列
    /// 永远补不上，导致 playlist_entries/recent_online_list/list_tracks 静默返回空。
    /// 此测试锁定该升级路径：旧库 init() 后上述查询必须全部可用。
    #[test]
    fn legacy_schema_upgrades_and_queries_work() {
        let conn = Connection::open_in_memory().unwrap();
        // 1) 旧库 schema（含 v0.1.0 首版就有、会触发“列已存在”的 downloaded 列）
        conn.execute_batch(
            r#"
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE folders (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL);
            CREATE TABLE tracks (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              path TEXT UNIQUE NOT NULL,
              title TEXT NOT NULL DEFAULT '',
              artist TEXT NOT NULL DEFAULT '',
              album TEXT NOT NULL DEFAULT '',
              album_artist TEXT NOT NULL DEFAULT '',
              track_no INTEGER NOT NULL DEFAULT 0,
              disc INTEGER NOT NULL DEFAULT 0,
              year INTEGER NOT NULL DEFAULT 0,
              duration REAL NOT NULL DEFAULT 0,
              format TEXT NOT NULL DEFAULT '',
              bitrate INTEGER NOT NULL DEFAULT 0,
              sample_rate INTEGER NOT NULL DEFAULT 0,
              bit_depth INTEGER NOT NULL DEFAULT 0,
              cover TEXT NOT NULL DEFAULT '',
              lrc_path TEXT NOT NULL DEFAULT '',
              size INTEGER NOT NULL DEFAULT 0,
              mtime INTEGER NOT NULL DEFAULT 0,
              added_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE playlist_tracks (
              playlist_id INTEGER NOT NULL,
              track_id INTEGER NOT NULL,
              position INTEGER NOT NULL DEFAULT 0,
              kind TEXT NOT NULL DEFAULT 'local',
              online_id TEXT NOT NULL DEFAULT '',
              PRIMARY KEY (playlist_id, kind, online_id, track_id)
            );
            CREATE TABLE sources (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE stats (track_id INTEGER PRIMARY KEY, play_count INTEGER NOT NULL DEFAULT 0, last_played INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE liked (track_id INTEGER PRIMARY KEY);
            CREATE TABLE online_tracks (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              kind TEXT NOT NULL,
              rid TEXT NOT NULL,
              title TEXT NOT NULL DEFAULT '',
              artist TEXT NOT NULL DEFAULT '',
              album TEXT NOT NULL DEFAULT '',
              cover TEXT NOT NULL DEFAULT '',
              duration_ms INTEGER NOT NULL DEFAULT 0,
              media_mid TEXT NOT NULL DEFAULT '',
              vip INTEGER NOT NULL DEFAULT 0,
              downloaded INTEGER NOT NULL DEFAULT 0,
              UNIQUE(kind, rid)
            );
            CREATE TABLE liked_online (
              rowid INTEGER PRIMARY KEY AUTOINCREMENT,
              kind TEXT NOT NULL,
              rid TEXT NOT NULL,
              liked_at INTEGER NOT NULL DEFAULT 0,
              UNIQUE(kind, rid)
            );
            "#,
        )
        .unwrap();
        // 2) 旧库里的既有数据：导入过歌单的在线条目 + 本地曲目
        upsert_online_track(
            &conn,
            "qq",
            "001Song",
            "歌 A",
            "歌手",
            "专辑",
            "http://c/1.jpg",
            200000,
            "M001",
            true,
        )
        .unwrap();
        add_online_to_playlist(&conn, 1, "qq", "001Song").unwrap();
        upsert_online_track(
            &conn,
            "netease",
            "101Song",
            "歌 B",
            "歌手",
            "专辑",
            "http://c/2.jpg",
            180000,
            "",
            false,
        )
        .unwrap();
        add_online_to_playlist(&conn, 1, "netease", "101Song").unwrap();

        // 3) 升级（init 的 SCHEMA 是 CREATE IF NOT EXISTS，不会动旧表；migrate 负责补列）
        conn.execute_batch(SCHEMA).unwrap();
        migrate(&conn);

        // 4) 三条曾静默失败的查询路径必须恢复
        // 4a) 歌单条目（歌单导入后“歌曲信息没被导入”的读取路径）
        let entries = playlist_entries(&conn, 1);
        assert_eq!(
            entries.len(),
            2,
            "playlist_entries 应返回 2 条，实际 {entries:?}"
        );
        assert_eq!(entries[0].title, "歌 A");
        assert_eq!(entries[1].title, "歌 B");
        assert_eq!(entries[0].vip, true);

        // 4b) 最近播放（在线）：记录后必须读得回来
        record_play_online(
            &conn,
            "qq",
            "001Song",
            "歌 A",
            "歌手",
            "专辑",
            "http://c/1.jpg",
            200000,
            "M001",
            true,
        );
        let recent = recent_online_list(&conn, 100);
        assert_eq!(
            recent.len(),
            1,
            "recent_online_list 应返回 1 条，实际 {recent:?}"
        );
        assert_eq!(recent[0].title, "歌 A");
        assert!(recent[0].last_played > 0);

        // 4c) 资料库列表（t.missing 列）
        let tracks = list_tracks(&conn);
        assert_eq!(tracks.len(), 0, "尚未入库本地曲目");

        // 5) 幂等：再次 migrate 不报错、不重复补列
        migrate(&conn);
        let entries2 = playlist_entries(&conn, 1);
        assert_eq!(entries2.len(), 2);
    }

    /// migrate 的 execute_batch 老写法回归：任何一条 ALTER 已存在即中止整批。
    /// 此测试保证新的逐列补列法即使某表已完全最新也能全部通过。
    #[test]
    fn migrate_is_idempotent_on_current_schema() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        migrate(&conn);
        migrate(&conn);
        let cols: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('online_tracks')")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert!(cols.contains(&"last_played".to_string()));
        assert!(cols.contains(&"play_count".to_string()));
        let one: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('tracks') WHERE name='missing'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(one, 1);
    }

    /// 重复导入歌单的合并语义：
    /// 1) 已有条目不重复；2) 已有条目的顺序（position）不被改写；
    /// 3) 用户手动加进列表的其他歌不被删除；
    /// 4) 远程歌单新增的歌追加到本地列表末尾；
    /// 5) 按远程 id（优先）/同名（旧数据回退）找到已有列表而不是新建。
    #[test]
    fn reimport_playlist_merges_without_duplicates_or_reorder() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        migrate(&conn);

        // 首次导入：远程歌单 3 首
        let pid = find_playlist_by_remote(&conn, "qq", "777", "我的最爱")
            .unwrap_or_else(|| create_playlist(&conn, "我的最爱").unwrap());
        conn.execute(
            "UPDATE playlists SET remote_kind='qq',remote_pid='777' WHERE id=?1",
            [pid],
        )
        .unwrap();
        for rid in ["a", "b", "c"] {
            add_online_to_playlist(&conn, pid, "qq", rid).unwrap();
        }
        // 用户手动再往这个列表加两首（本地曲目 + 另一首在线）
        add_to_playlist(&conn, pid, 42).unwrap();
        add_online_to_playlist(&conn, pid, "netease", "n1").unwrap();
        // 用户手动调过顺序：把 c（position 序里的第 3 项）挪到最前
        let ids: Vec<i64> = playlist_entries(&conn, pid)
            .iter()
            .map(|e| e.rowid)
            .collect();
        let c_rowid = ids[2];
        let mut reordered: Vec<i64> = ids.iter().copied().filter(|r| *r != c_rowid).collect();
        reordered.insert(0, c_rowid); // c 放到最前
        reorder_playlist(&conn, pid, &reordered).unwrap();

        // 远程歌单更新：少了一首 b，多了两首新歌 d/e（a、c 还在）
        let merged = find_playlist_by_remote(&conn, "qq", "777", "我的最爱").unwrap();
        assert_eq!(merged, pid, "同远程 id 应命中已有列表");
        let mut added = 0;
        for rid in ["a", "c", "d", "e"] {
            if add_online_to_playlist(&conn, pid, "qq", rid).unwrap() {
                added += 1;
            }
        }
        assert_eq!(added, 2, "只有 d/e 是新歌");

        // 最终列表：5 首原有（a c b 42 n1，c 在前）+ 2 首新歌在末尾；
        // 远程删掉的 b 仍保留（本地不追随远程删除）
        let entries = playlist_entries(&conn, pid);
        let seq: Vec<(String, String)> = entries
            .iter()
            .map(|e| (e.kind.clone(), e.online_id.clone()))
            .collect();
        assert_eq!(
            seq,
            vec![
                ("qq".into(), "c".into()),
                ("qq".into(), "a".into()),
                ("qq".into(), "b".into()),
                ("local".into(), "".into()),
                ("netease".into(), "n1".into()),
                ("qq".into(), "d".into()),
                ("qq".into(), "e".into()),
            ],
            "合并后顺序：手动序保持、手动加的歌保留、新歌在末尾，实际 {seq:?}"
        );

        // 同名回退：无远程标识的旧列表按名字匹配（旧版本导入的数据）
        let legacy = create_playlist(&conn, "我的最爱").unwrap();
        assert!(find_playlist_by_remote(&conn, "netease", "999", "我的最爱").is_none());
        conn.execute(
            "UPDATE playlists SET origin_name=name WHERE id=?1",
            [legacy],
        )
        .unwrap();
        let hit = find_playlist_by_remote(&conn, "netease", "999", "我的最爱").unwrap();
        assert_eq!(hit, legacy, "无远程 id 时应同名匹配到旧列表");
        // 已带远程标识的列表不再参与同名匹配
        let miss = find_playlist_by_remote(&conn, "netease", "888", "不存在的名字");
        assert!(miss.is_none());
    }

    #[test]
    fn download_history_resolves_only_the_recorded_path() {
        let conn = init(std::path::Path::new(":memory:")).unwrap();
        conn.execute(
            "INSERT INTO tracks(path,title) VALUES('A/song.mp3','song'),('B/song.mp3','song')",
            [],
        )
        .unwrap();
        upsert_online_track(&conn, "qq", "q", "song", "artist", "", "", 0, "", false).unwrap();
        mark_online_downloaded(&conn, "qq", "q", "B/song.mp3").unwrap();
        assert_eq!(downloaded_online_list(&conn)[0].track_id, 2);
        conn.execute("UPDATE tracks SET missing=1 WHERE id=2", [])
            .unwrap();
        assert_eq!(downloaded_online_list(&conn)[0].track_id, 0);
        delete_tracks(&conn, &[2]).unwrap();
        assert!(downloaded_online_list(&conn).is_empty());
    }

    #[test]
    fn playlist_import_rolls_back_metadata_on_failure() {
        let conn = init(std::path::Path::new(":memory:")).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER stop_import BEFORE INSERT ON playlist_tracks
            BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
        )
        .unwrap();
        let row = OnlineTrackRow {
            rid: "1".into(),
            title: "1".into(),
            artist: String::new(),
            album: String::new(),
            cover: String::new(),
            duration_ms: 1000,
            media_mid: String::new(),
            vip: false,
        };
        assert!(import_online_tracks(&conn, "qq", "p", "mix", &[row]).is_err());
        assert!(list_playlists(&conn).is_empty());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM online_tracks", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn migration_preserves_long_audio_and_import_preserves_local_lists() {
        let conn = init(std::path::Path::new(":memory:")).unwrap();
        upsert_online_track(&conn, "kugou", "id", "live", "", "", "", 5400000, "", false).unwrap();
        migrate(&conn);
        let duration: i64 = conn
            .query_row("SELECT duration_ms FROM online_tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(duration, 5400000);
        let own = create_playlist(&conn, "mix").unwrap();
        let (remote, _) = import_online_tracks(&conn, "qq", "101", "mix", &[]).unwrap();
        assert_ne!(own, remote);
        assert_eq!(
            import_online_tracks(&conn, "qq", "101", "new", &[])
                .unwrap()
                .0,
            remote
        );
        conn.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(save_setting(&conn, "volume", "1").is_err());
        assert!(like_track(&conn, 1, true).is_err());
    }

    #[test]
    fn lyrics_cache_migration_and_clear_preserve_manual() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        // 写入旧缓存、当前版本缓存与本地自动/手动缓存
        set_lyrics_cache(&conn, "qq", "mid1", "{}");
        set_lyrics_cache(&conn, "qq2", "mid_old", "{}");
        set_lyrics_cache(&conn, "netease", "100", "{}");
        set_lyrics_cache(&conn, "kugou", "h1", "{}");
        set_lyrics_cache(&conn, online_lyrics_cache_kind("qq"), "mid2", "{}");
        set_lyrics_cache(&conn, online_lyrics_cache_kind("netease"), "200", "{}");
        set_lyrics_cache(&conn, online_lyrics_cache_kind("kugou"), "h2", "{}");
        set_lyrics_cache(&conn, "local_auto", "1", "{}");
        set_lyrics_cache(&conn, "local_manual", "2", "{}");

        // migrate 应清除旧命名空间，保留当前版本与本地缓存
        migrate(&conn);
        assert!(get_lyrics_cache(&conn, "qq", "mid1").is_none());
        assert!(get_lyrics_cache(&conn, "qq2", "mid_old").is_none());
        assert!(get_lyrics_cache(&conn, "netease", "100").is_none());
        assert!(get_lyrics_cache(&conn, "kugou", "h1").is_none());
        assert!(get_lyrics_cache(&conn, "qq4", "mid2").is_some());
        assert!(get_lyrics_cache(&conn, "netease3", "200").is_some());
        assert!(get_lyrics_cache(&conn, "kugou3", "h2").is_some());
        assert!(get_lyrics_cache(&conn, "local_auto", "1").is_some());
        assert!(get_lyrics_cache(&conn, "local_manual", "2").is_some());

        // clear_auto_lyrics_cache 应清理所有在线与 local_auto，唯独保留 local_manual
        let removed = clear_auto_lyrics_cache(&conn);
        assert_eq!(removed, 4);
        assert!(get_lyrics_cache(&conn, "qq4", "mid2").is_none());
        assert!(get_lyrics_cache(&conn, "netease3", "200").is_none());
        assert!(get_lyrics_cache(&conn, "kugou3", "h2").is_none());
        assert!(get_lyrics_cache(&conn, "local_auto", "1").is_none());
        assert!(get_lyrics_cache(&conn, "local_manual", "2").is_some());
    }

    #[test]
    fn remove_folder_preserves_tracks_covered_by_remaining_nested_folder() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        let sep = std::path::MAIN_SEPARATOR;
        let parent = format!("music_root{sep}lib");
        let child = format!("music_root{sep}lib{sep}downloads");
        let (parent_id, _) = add_folder(&conn, &parent).unwrap();
        let (child_id, _) = add_folder(&conn, &child).unwrap();
        let in_parent_only = format!("{parent}{sep}a.flac");
        let in_child = format!("{child}{sep}b.flac");
        let make_track = |p: &str| NewTrack {
            path: p.to_string(),
            title: "t".into(),
            artist: "a".into(),
            album: "al".into(),
            album_artist: String::new(),
            track_no: 0,
            disc: 0,
            year: 0,
            duration: 180.0,
            format: "flac".into(),
            bitrate: 1000,
            sample_rate: 44100,
            bit_depth: 16,
            cover: String::new(),
            lrc_path: String::new(),
            size: 1000,
            mtime: 1,
        };
        upsert_track(&conn, &make_track(&in_parent_only)).unwrap();
        upsert_track(&conn, &make_track(&in_child)).unwrap();

        // 移除子目录：父目录仍在监控，子目录里的曲目不应被标 missing
        remove_folder(&conn, child_id).unwrap();
        let active: Vec<String> = list_tracks(&conn)
            .into_iter()
            .filter(|t| !t.missing)
            .map(|t| t.path)
            .collect();
        assert_eq!(active.len(), 2);

        // 再重新加入子目录并移除父目录：仅父目录独占曲目被标 missing，子目录曲目仍存活
        let _ = add_folder(&conn, &child).unwrap();
        remove_folder(&conn, parent_id).unwrap();
        let active2: Vec<String> = list_tracks(&conn)
            .into_iter()
            .filter(|t| !t.missing)
            .map(|t| t.path)
            .collect();
        assert_eq!(active2, vec![in_child]);
    }
}
