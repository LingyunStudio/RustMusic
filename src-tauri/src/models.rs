use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackMeta {
    pub id: i64,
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
    pub has_lrc: bool,
    pub size: i64,
    pub mtime: i64,
    pub liked: bool,
    pub play_count: i64,
    pub last_played: i64,
    /// 首次喜欢的时间（unix 秒，0 = 未喜欢过；“我喜欢”排序用）
    pub liked_at: i64,
    /// 文件已不在任何监控目录下（软删除：保留记录供“我喜欢/最近播放”，资料库隐藏）
    pub missing: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntryMeta {
    pub rowid: i64,
    /// local | netease | qq
    pub kind: String,
    pub track_id: Option<i64>,
    pub online_id: Option<String>,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration: f64,
    /// 在线条目（QQ）的媒体 mid，播放/下载取链接时需要
    #[serde(default)]
    pub media_mid: String,
    /// 在线条目是否 VIP 曲目（前端显示 VIP 角标）
    #[serde(default)]
    pub vip: bool,
    /// 最近播放时间（unix 秒，0 = 无记录；“最近播放”合并排序用）
    #[serde(default)]
    pub last_played: i64,
    /// 收藏时间（unix 秒，0 = 无记录；“我喜欢”合并排序用）
    #[serde(default)]
    pub liked_at: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub track_ids: Vec<i64>,
    pub entries: Vec<PlaylistEntryMeta>,
    /// 歌单总曲目数（列表摘要态无需全量序列化 entries 即可直接展示）
    #[serde(default)]
    pub entry_count: usize,
    /// 当前 entries 明细是否已加载（摘要态空列表为 true，非空未拉明细为 false）
    #[serde(default)]
    pub entries_loaded: bool,
    /// 第一首歌的封面（在线条目为 URL，本地为文件路径）
    pub cover: String,
    pub created_at: i64,
    /// 来源远程歌单标识（netease/qq + 远程歌单 id；空 = 普通本地列表）。
    /// 重复导入时按它合并进已有列表
    #[serde(default)]
    pub remote_kind: String,
    #[serde(default)]
    pub remote_pid: String,
    /// 原始导入名（导入时的远程歌单名）：改名后仍能认出来源，
    /// 界面提示 + 重导入按名兜底匹配用
    #[serde(default)]
    pub origin_name: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SourceItem {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: Option<u64>,
    pub text: String,
    /// 逐字时间戳（yrc/增强 LRC）；缺省时前端按文字长度加权推进
    #[serde(skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<Word>>,
    /// 行级翻译（网易 tlyric）；随当前行小字展示，无翻译时省略
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trans: Option<String>,
}

/// 一个字（或词）的起止时间
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LyricsPayload {
    pub synced: bool,
    pub lines: Vec<LyricLine>,
    /// 歌词来源标记（"逐字 KRC"/"行级 LRC"/"字幕 B站"…，诊断用）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

impl LyricsPayload {
    pub fn new(synced: bool, lines: Vec<LyricLine>) -> Self {
        Self {
            synced,
            lines,
            source: None,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub volume: f32,
    pub speed: f32,
    pub eq_gains: Vec<f32>,
    pub eq_enabled: bool,
    pub eq_preamp: f32,
    pub eq_anti_clip: bool,
    pub replay_gain: bool,
    pub pitch_preserve: bool,
    /// standard | high | lossless
    pub quality: String,
    /// 三源分别的播放音质（缺省回落到 quality）
    pub quality_netease: String,
    pub quality_qq: String,
    pub quality_kugou: String,
    /// 音源缓存上限（字节），0 = 不限制
    pub cache_limit: u64,
    /// 关闭主窗口行为：tray（默认，隐藏到托盘）| exit（退出应用）
    pub close_action: String,
    /// 启动时自动检查 GitHub 更新（默认开启）
    pub auto_update: bool,
    /// WASAPI 独占模式（默认关闭；切换后下一首生效）
    pub wasapi_exclusive: bool,
    /// 界面语言：auto（自动检测系统语言）| zh | en
    pub language: String,
    /// 网络代理模式：auto（默认，跟随系统）| custom（自定义代理）| direct（直连）
    pub proxy_mode: String,
    /// 自定义代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）
    pub proxy_url: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserPlaylistMeta {
    pub id: i64,
    pub name: String,
    pub track_count: i64,
}

/// 在线搜索联想建议条目（关键词 / 单曲 / 歌手 / 专辑 / 歌单）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSuggestItem {
    /// "keyword" | "song" | "artist" | "album" | "playlist"
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub cover: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSearchSuggest {
    pub source: String,
    pub keyword: String,
    pub items: Vec<OnlineSuggestItem>,
}

/// 在线搜索：歌手条目（显式携带 source，确保网易云/QQ/酷狗严格隔离不串台）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineArtistItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub cover: String,
    pub alias: String,
    pub song_count: i64,
    pub album_count: i64,
}

/// 在线搜索：专辑条目（显式携带 source）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineAlbumItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub artist: String,
    pub cover: String,
    pub publish_time: String,
    pub song_count: i64,
}

/// 在线搜索：歌单条目（显式携带 source）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlinePlaylistItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub creator: String,
    pub cover: String,
    pub track_count: i64,
    pub play_count: i64,
    pub description: String,
}

/// 清理在线歌词搜索返回的片段：反转义 HTML 实体、移除 <em>/<strong>/<br/> 标签、规整换行
pub fn clean_lyric_snippet(raw: &str) -> String {
    let decoded = raw
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&");
    // 先把 <br> / <br/> / <br /> 转成换行
    let with_nl = decoded
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n")
        .replace("<BR/>", "\n")
        .replace("<BR>", "\n")
        .replace("\\n", "\n");
    // 剥离剩余 HTML 标签（如 <em> / <strong class="keyword"> / <b>）
    let mut plain = String::with_capacity(with_nl.len());
    let mut in_tag = false;
    for ch in with_nl.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let lines: Vec<String> = plain
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .take(4)
        .collect();
    lines.join(" / ")
}

#[cfg(test)]
mod tests {
    use super::clean_lyric_snippet;

    #[test]
    fn clean_lyric_snippet_strips_html_and_entities() {
        let raw = "&lt;strong class=&quot;keyword&quot;&gt;窗外的麻雀&lt;/strong&gt;在电线杆上多嘴&lt;br/&gt;你说这一句很有夏天的感觉&lt;br/&gt;<em>手中的铅笔</em>在纸上来来回回";
        let got = clean_lyric_snippet(raw);
        assert_eq!(
            got,
            "窗外的麻雀在电线杆上多嘴 / 你说这一句很有夏天的感觉 / 手中的铅笔在纸上来来回回"
        );
    }

    #[test]
    #[ignore]
    fn live_typed_search_all_three_sources() {
        // 网易云 5 类 + 详情
        for cat in ["song", "artist", "lyric", "album", "playlist"] {
            let kw = if cat == "lyric" {
                "窗外的麻雀"
            } else {
                "周杰伦"
            };
            let r = crate::netease::search_typed(kw, cat, 5, 0, None)
                .unwrap_or_else(|e| panic!("netease {cat} failed: {e}"));
            assert_eq!(r.source, "netease");
            match cat {
                "song" => assert!(!r.songs.is_empty(), "netease song empty"),
                "artist" => {
                    assert!(!r.artists.is_empty(), "netease artist empty");
                    assert!(r.artists.iter().all(|a| a.source == "netease"));
                    let aid: i64 = r.artists[0].id.parse().unwrap();
                    let detail =
                        crate::netease::artist_tracks(aid, None).expect("netease artist_tracks");
                    assert!(!detail.songs.is_empty(), "netease artist_tracks empty");
                }
                "lyric" => {
                    assert!(!r.lyrics.is_empty(), "netease lyric empty");
                    assert!(
                        !r.lyrics[0].lyric_snippet.is_empty(),
                        "netease lyric snippet empty"
                    );
                }
                "album" => {
                    assert!(!r.albums.is_empty(), "netease album empty");
                    assert!(r.albums.iter().all(|a| a.source == "netease"));
                    let aid: i64 = r.albums[0].id.parse().unwrap();
                    let detail =
                        crate::netease::album_tracks(aid, None).expect("netease album_tracks");
                    assert!(!detail.songs.is_empty(), "netease album_tracks empty");
                }
                "playlist" => {
                    assert!(!r.playlists.is_empty(), "netease playlist empty");
                    assert!(r.playlists.iter().all(|p| p.source == "netease"));
                    let pid: i64 = r.playlists[0].id.parse().unwrap();
                    let tracks =
                        crate::netease::playlist_tracks(pid, "").expect("netease playlist_tracks");
                    assert!(!tracks.is_empty(), "netease playlist_tracks empty");
                }
                _ => {}
            }
            println!("✓ netease {cat} OK");
        }

        // QQ 音乐 5 类 + 详情
        for cat in ["song", "artist", "lyric", "album", "playlist"] {
            let kw = if cat == "lyric" {
                "窗外的麻雀"
            } else {
                "周杰伦"
            };
            let r = crate::qq::search_typed(kw, cat, 5, 1)
                .unwrap_or_else(|e| panic!("qq {cat} failed: {e}"));
            assert_eq!(r.source, "qq");
            match cat {
                "song" => assert!(!r.songs.is_empty(), "qq song empty"),
                "artist" => {
                    assert!(!r.artists.is_empty(), "qq artist empty");
                    assert!(r.artists.iter().all(|a| a.source == "qq"));
                    let detail =
                        crate::qq::singer_tracks(&r.artists[0].id, 1).expect("qq singer_tracks");
                    assert!(!detail.songs.is_empty(), "qq singer_tracks empty");
                }
                "lyric" => {
                    assert!(!r.lyrics.is_empty(), "qq lyric empty");
                    assert!(
                        !r.lyrics[0].lyric_snippet.is_empty(),
                        "qq lyric snippet empty"
                    );
                }
                "album" => {
                    assert!(!r.albums.is_empty(), "qq album empty");
                    assert!(r.albums.iter().all(|a| a.source == "qq"));
                    let detail = crate::qq::album_tracks(&r.albums[0].id).expect("qq album_tracks");
                    assert!(!detail.songs.is_empty(), "qq album_tracks empty");
                }
                "playlist" => {
                    assert!(!r.playlists.is_empty(), "qq playlist empty");
                    assert!(r.playlists.iter().all(|p| p.source == "qq"));
                    let pid: i64 = r.playlists[0].id.parse().unwrap();
                    let pl = crate::qq::public_playlist_tracks(pid).expect("qq playlist_tracks");
                    assert!(!pl.songs.is_empty(), "qq playlist_tracks empty");
                }
                _ => {}
            }
            println!("✓ qq {cat} OK");
        }

        // 酷狗 5 类 + 详情
        for cat in ["song", "artist", "lyric", "album", "playlist"] {
            let kw = if cat == "lyric" {
                "窗外的麻雀"
            } else {
                "周杰伦"
            };
            let r = crate::kugou::search_typed(kw, cat, 1)
                .unwrap_or_else(|e| panic!("kugou {cat} failed: {e}"));
            assert_eq!(r.source, "kugou");
            match cat {
                "song" => assert!(!r.songs.is_empty(), "kugou song empty"),
                "artist" => {
                    assert!(!r.artists.is_empty(), "kugou artist empty");
                    assert!(r.artists.iter().all(|a| a.source == "kugou"));
                    let aid: u64 = r.artists[0].id.parse().unwrap();
                    let detail = crate::kugou::singer_tracks(aid, 1).expect("kugou singer_tracks");
                    assert!(!detail.songs.is_empty(), "kugou singer_tracks empty");
                }
                "lyric" => {
                    assert!(!r.lyrics.is_empty(), "kugou lyric empty");
                    assert!(
                        !r.lyrics[0].lyric_snippet.is_empty(),
                        "kugou lyric snippet empty"
                    );
                }
                "album" => {
                    assert!(!r.albums.is_empty(), "kugou album empty");
                    assert!(r.albums.iter().all(|a| a.source == "kugou"));
                    let aid: u64 = r.albums[0].id.parse().unwrap();
                    let detail = crate::kugou::album_tracks(aid, 1).expect("kugou album_tracks");
                    assert!(!detail.songs.is_empty(), "kugou album_tracks empty");
                }
                "playlist" => {
                    assert!(!r.playlists.is_empty(), "kugou playlist empty");
                    assert!(r.playlists.iter().all(|p| p.source == "kugou"));
                    let pid = &r.playlists[0].id;
                    let pl = if let Some(s) = pid.strip_prefix("sid:") {
                        crate::kugou::special_tracks(s.parse().unwrap())
                            .expect("kugou special_tracks")
                    } else {
                        crate::kugou::playlist_tracks(pid).expect("kugou playlist_tracks")
                    };
                    assert!(!pl.songs.is_empty(), "kugou playlist_tracks empty");
                }
                _ => {}
            }
            println!("✓ kugou {cat} OK");
        }
    }
}
