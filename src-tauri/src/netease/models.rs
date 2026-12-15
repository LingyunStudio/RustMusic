//! 网易云数据模型。

use serde::{Deserialize, Serialize};

// ---------- 数据模型 ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NetSong {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub ar: Vec<NetArtist>,
    #[serde(default, alias = "artists", skip_serializing)]
    pub ar_legacy: Vec<NetArtist>,
    #[serde(default)]
    pub al: NetAlbum,
    #[serde(default, alias = "album", skip_serializing)]
    pub al_legacy: serde_json::Value,
    #[serde(default)]
    pub dt: i64,
    #[serde(default, alias = "duration", skip_serializing)]
    pub dt_legacy: i64,
    #[serde(default)]
    pub fee: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct NetArtist {
    #[serde(default)]
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct NetAlbum {
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "picUrl")]
    pub pic_url: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetSearchResult {
    pub total: i64,
    pub songs: Vec<NetSong>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetLyricItem {
    pub song: NetSong,
    pub lyric_snippet: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetTypedSearchResult {
    pub source: String,
    pub search_type: String,
    pub total: i64,
    pub has_more: bool,
    pub songs: Vec<NetSong>,
    pub lyrics: Vec<NetLyricItem>,
    pub artists: Vec<crate::models::OnlineArtistItem>,
    pub albums: Vec<crate::models::OnlineAlbumItem>,
    pub playlists: Vec<crate::models::OnlinePlaylistItem>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetCollectionDetail {
    pub id: i64,
    pub name: String,
    pub cover: String,
    pub subtitle: String,
    pub songs: Vec<NetSong>,
}

#[allow(dead_code)]
impl NetSong {
    pub fn artist_str(&self) -> String {
        let artists = if self.ar.is_empty() {
            &self.ar_legacy
        } else {
            &self.ar
        };
        artists
            .iter()
            .map(|a| a.name.as_str())
            .collect::<Vec<_>>()
            .join(" / ")
    }

    pub fn duration_ms(&self) -> i64 {
        if self.dt > 0 {
            self.dt
        } else {
            self.dt_legacy
        }
    }

    pub fn album_name(&self) -> String {
        if !self.al.name.is_empty() {
            return self.al.name.clone();
        }
        self.al_legacy
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    }

    pub fn cover_url(&self) -> Option<String> {
        if let Some(u) = &self.al.pic_url {
            return Some(u.clone());
        }
        self.al_legacy
            .get("picUrl")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    }
}
