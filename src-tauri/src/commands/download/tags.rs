//! 下载音频文件的元数据、内嵌封面与内嵌歌词标签写入。

use std::io::Read;

/// 给下载的音频写标签（标题/艺术家/专辑/封面/歌词）
pub(super) fn write_tags(
    path: &std::path::Path,
    title: &str,
    artist: &str,
    album: &str,
    cover_url: &str,
    lyrics: Option<&str>,
) {
    let _ = (|| -> Result<(), String> {
        use lofty::prelude::*;
        let mut tagged = lofty::read_from_path(path).map_err(|e| e.to_string())?;
        let tag_type = tagged.file_type().primary_tag_type();
        {
            let tag = match tagged.primary_tag_mut() {
                Some(t) => t,
                None => {
                    tagged.insert_tag(lofty::tag::Tag::new(tag_type));
                    tagged
                        .primary_tag_mut()
                        .ok_or(crate::i18n::pick("无主标签", "Missing primary tag"))?
                }
            };
            tag.insert_text(lofty::tag::ItemKey::TrackTitle, title.to_string());
            if !artist.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::TrackArtist, artist.to_string());
            }
            if !album.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::AlbumTitle, album.to_string());
            }
            if let Some(lrc) = lyrics.filter(|l| !l.trim().is_empty()) {
                tag.insert_text(lofty::tag::ItemKey::Lyrics, lrc.to_string());
            }
            if !cover_url.is_empty() {
                let cover_res = if cover_url.contains("/rest/getCoverArt") {
                    crate::net::call_direct_then_proxy(
                        cover_url,
                        std::time::Duration::from_secs(15),
                        |agent| {
                            agent
                                .get(cover_url)
                                .set("User-Agent", "Mozilla/5.0")
                                .timeout(std::time::Duration::from_secs(15))
                                .call()
                        },
                    )
                } else {
                    crate::net::shared_agent()
                        .get(cover_url)
                        .set("User-Agent", "Mozilla/5.0")
                        .timeout(std::time::Duration::from_secs(15))
                        .call()
                };
                if let Ok(resp) = cover_res {
                    let mut data = Vec::new();
                    if resp
                        .into_reader()
                        .take(8 * 1024 * 1024)
                        .read_to_end(&mut data)
                        .is_ok()
                        && !data.is_empty()
                    {
                        let mime = if cover_url.contains(".png") {
                            lofty::picture::MimeType::Png
                        } else {
                            lofty::picture::MimeType::Jpeg
                        };
                        let pic = lofty::picture::Picture::new_unchecked(
                            lofty::picture::PictureType::CoverFront,
                            Some(mime),
                            None,
                            data,
                        );
                        tag.push_picture(pic);
                    }
                }
            }
        }
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        tagged
            .save_to(&mut file, lofty::config::WriteOptions::default())
            .map_err(|e| e.to_string())?;
        Ok(())
    })();
}
